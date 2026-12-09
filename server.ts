import { join, normalize } from 'node:path';
import {
  SESSION_TTL_SECONDS,
  VERIFICATION_TTL_MINUTES,
  buildFriendshipPairKey,
  createAnonymousAccount,
  db,
  generateRandomToken,
  generateSixDigitCode,
  getCurrentWeekWindow,
  getRewardById,
  getUserState,
  hashSecret,
  initializeDatabase,
  mergeAnonymousUserIntoAccount,
  normalizeHandle,
  resolveSessionByRawToken,
  validateHandle,
  type FriendshipRow,
  type UserRow
} from './db/schema.ts';
import { planPublicTransitRoute } from './src/services/transitRouter.js';
import { geocodeAddress, reverseGeocodeCoords } from './src/services/geocoding.js';

initializeDatabase();

const ROOT_DIR = import.meta.dir;
const PORT = Number(process.env.PORT || 3000);
const DEVICE_COOKIE_NAME = 'verdant_device';

interface RouteStepSummary {
  label: string;
  duration: string;
  highlighted: boolean;
}

interface RouteGeometryPayload {
  source: 'osrm' | 'fallback';
  coordinates: [number, number][] | null;
  distanceKm?: number;
  durationMin?: number;
  steps?: RouteStepSummary[];
}

interface GeocodePlace {
  id: string;
  name: string;
  area: string;
  lat: number;
  lng: number;
  isGeocoded: boolean;
}

const routeGeometryCache = new Map<string, RouteGeometryPayload>();
const geocodeCache = new Map<string, { source: string; results: GeocodePlace[] }>();
const reverseGeocodeCache = new Map<string, { source: string; place: GeocodePlace | null }>();

function mapModeToOsrmProfile(mode: string): 'foot' | 'bike' | 'driving' {
  if (mode === 'bike') return 'bike';
  if (mode === 'car') return 'driving';
  return 'foot';
}

function formatStepDuration(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60));
  return `${mins} min`;
}

function describeOsrmStep(step: {
  name?: string;
  maneuver?: { type?: string; modifier?: string };
}): string {
  const street = (step.name || '').trim();
  const type = step.maneuver?.type || 'continue';
  const modifier = step.maneuver?.modifier ? step.maneuver.modifier.replaceAll('-', ' ') : '';

  if (type === 'depart') return street ? `Start on ${street}` : 'Start your journey';
  if (type === 'arrive') return 'Arrive at destination';
  if (type === 'roundabout' || type === 'rotary') {
    return street ? `Exit roundabout onto ${street}` : 'Take roundabout exit';
  }
  if (type === 'turn' && modifier) {
    return street ? `Turn ${modifier} onto ${street}` : `Turn ${modifier}`;
  }
  return street ? `Continue on ${street}` : 'Continue straight';
}

function summarizeOsrmSteps(
  rawSteps: Array<{ duration?: number; distance?: number; name?: string; maneuver?: { type?: string; modifier?: string } }>
): RouteStepSummary[] {
  if (!rawSteps || rawSteps.length === 0) return [];

  const meaningful = rawSteps.filter((s, idx) => {
    if (idx === 0 || idx === rawSteps.length - 1) return true;
    return (s.distance || 0) >= 80 && Boolean((s.name || '').trim());
  });

  const picked =
    meaningful.length <= 5
      ? meaningful
      : [
          meaningful[0],
          ...meaningful
            .slice(1, -1)
            .sort((a, b) => (b.distance || 0) - (a.distance || 0))
            .slice(0, 3),
          meaningful[meaningful.length - 1]
        ];

  let longestIdx = 0;
  let longestDist = -1;
  picked.forEach((step, idx) => {
    if ((step.distance || 0) > longestDist) {
      longestDist = step.distance || 0;
      longestIdx = idx;
    }
  });

  return picked.map((step, idx) => ({
    label: describeOsrmStep(step),
    duration: idx === picked.length - 1 && (step.duration || 0) < 30 ? 'Arrival' : formatStepDuration(step.duration || 60),
    highlighted: idx === longestIdx
  }));
}

function parseCookie(request: Request, cookieName: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [rawKey, ...rest] = part.trim().split('=');
    if (rawKey === cookieName) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

function parseDeviceLabel(request: Request): string {
  const ua = request.headers.get('user-agent') || '';
  if (/iPhone|iPad/i.test(ua)) return 'iOS Safari';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Firefox/i.test(ua)) return 'Firefox';
  if (/Edg/i.test(ua)) return 'Edge';
  if (/Chrome/i.test(ua)) return 'Chrome';
  if (/Safari/i.test(ua)) return 'Safari';
  return 'Web browser';
}

function buildSessionCookieHeader(rawToken: string, isHttps: boolean): string {
  const securePart = isHttps ? '; Secure' : '';
  return `${DEVICE_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${securePart}`;
}

interface AuthContext {
  userId: string;
  tokenHash: string;
  setCookieHeader: string | null;
}

/**
 * Resolve existing anonymous/saved device cookie, or mint a new anonymous device account seamlessly.
 */
function ensureDeviceSession(request: Request, url: URL): AuthContext {
  const rawToken = parseCookie(request, DEVICE_COOKIE_NAME);
  if (rawToken) {
    const resolved = resolveSessionByRawToken(rawToken);
    if (resolved) {
      return {
        userId: resolved.user.id,
        tokenHash: resolved.session.token_hash,
        setCookieHeader: null
      };
    }
  }

  const created = createAnonymousAccount(parseDeviceLabel(request));
  const isHttps = url.protocol === 'https:';
  return {
    userId: created.userId,
    tokenHash: created.tokenHash,
    setCookieHeader: buildSessionCookieHeader(created.rawToken, isHttps)
  };
}

function jsonResponse(data: unknown, status = 200, setCookieHeader: string | null = null): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  if (setCookieHeader) {
    headers.append('Set-Cookie', setCookieHeader);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function errorResponse(message: string, status = 400, setCookieHeader: string | null = null): Response {
  return jsonResponse({ error: message }, status, setCookieHeader);
}

function buildStatePayload(userId: string) {
  return {
    ...getUserState(userId),
    config: {
      cartoApiKey: process.env.CARTO_BASEMAPS_API_KEY || ''
    }
  };
}

/**
 * Send magic link & 6-digit code via Resend when RESEND_API_KEY is configured,
 * or provide clean local verification output when running locally without SMTP.
 */
async function deliverMagicLinkEmail(email: string, code: string, magicLinkUrl: string): Promise<'email' | 'local'> {
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.VERDANT_FROM_EMAIL || 'Verdant <onboarding@resend.dev>';

  if (resendKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: `Your Verdant verification code: ${code}`,
        html: `
          <div style="font-family:Inter,sans-serif;color:#183f32;padding:24px;">
            <h2>Save your Verdant progress</h2>
            <p>Enter this 6-digit code in the app:</p>
            <p style="font-size:28px;font-weight:700;letter-spacing:4px;">${code}</p>
            <p>Or open your one-time magic link directly:</p>
            <p><a href="${magicLinkUrl}">${magicLinkUrl}</a></p>
            <p style="color:#667469;font-size:12px;">Expires in ${VERIFICATION_TTL_MINUTES} minutes.</p>
          </div>
        `
      })
    });
    if (res.ok) return 'email';
  }

  return 'local';
}

interface VerificationRecord {
  id: number;
  token_hash: string;
  code: string;
  user_id: string;
  email: string;
  expires_at: string;
  consumed_at: string | null;
}

/**
 * Complete email verification: either upgrade anonymous account in place,
 * or merge anonymous guest trips into an existing saved email account.
 */
function applyEmailVerification(
  record: VerificationRecord,
  currentAuth: AuthContext
): { finalUserId: string; action: 'upgraded' | 'merged' | 'switched'; mergedTripsCount: number } {
  const nowIso = new Date().toISOString();
  db.query('UPDATE email_verifications SET consumed_at = ? WHERE id = ?').run(nowIso, record.id);

  const existingOwner = db
    .query('SELECT * FROM users WHERE email = ?')
    .get(record.email) as UserRow | null;

  const currentUser = db
    .query('SELECT * FROM users WHERE id = ?')
    .get(currentAuth.userId) as UserRow;

  if (existingOwner && existingOwner.id !== currentUser.id) {
    if (currentUser.is_anonymous) {
      const merged = mergeAnonymousUserIntoAccount(
        currentUser.id,
        existingOwner.id,
        currentAuth.tokenHash
      );
      return {
        finalUserId: existingOwner.id,
        action: 'merged',
        mergedTripsCount: merged.mergedTripsCount
      };
    }

    db.query('UPDATE sessions SET user_id = ?, last_seen_at = ? WHERE token_hash = ?').run(
      existingOwner.id,
      nowIso,
      currentAuth.tokenHash
    );
    return {
      finalUserId: existingOwner.id,
      action: 'switched',
      mergedTripsCount: 0
    };
  }

  // If the magic link was clicked on a different browser than the one that requested it,
  // upgrade the original requester account so none of its anonymous trips are lost.
  if (!existingOwner && record.user_id !== currentUser.id) {
    const requester = db
      .query('SELECT * FROM users WHERE id = ?')
      .get(record.user_id) as UserRow | null;
    if (requester) {
      db.query(
        'UPDATE users SET email = ?, is_anonymous = 0, onboarding_completed = 1, updated_at = ? WHERE id = ?'
      ).run(record.email, nowIso, requester.id);

      let mergedTripsCount = 0;
      if (currentUser.is_anonymous) {
        const merged = mergeAnonymousUserIntoAccount(
          currentUser.id,
          requester.id,
          currentAuth.tokenHash
        );
        mergedTripsCount = merged.mergedTripsCount;
      } else {
        db.query('UPDATE sessions SET user_id = ?, last_seen_at = ? WHERE token_hash = ?').run(
          requester.id,
          nowIso,
          currentAuth.tokenHash
        );
      }

      return {
        finalUserId: requester.id,
        action: mergedTripsCount > 0 ? 'merged' : 'upgraded',
        mergedTripsCount
      };
    }
  }

  // Upgrade current anonymous (or same) user in place to an online email account
  db.query(
    'UPDATE users SET email = ?, is_anonymous = 0, onboarding_completed = 1, updated_at = ? WHERE id = ?'
  ).run(record.email, nowIso, currentUser.id);

  return {
    finalUserId: currentUser.id,
    action: 'upgraded',
    mergedTripsCount: 0
  };
}

/**
 * Safely resolve static file paths within project root.
 */
async function serveStaticFile(pathname: string): Promise<Response> {
  const cleanPath = pathname === '/' ? '/index.html' : pathname;
  const normalized = normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(ROOT_DIR, normalized);

  if (!filePath.startsWith(ROOT_DIR)) {
    return new Response('Forbidden', { status: 403 });
  }

  if (
    normalized.startsWith('/db/') ||
    normalized.startsWith('/tests/') ||
    normalized.startsWith('/functions/') ||
    normalized.startsWith('/scripts/') ||
    normalized.startsWith('/dist/') ||
    normalized === '/server.ts' ||
    normalized === '/package.json' ||
    normalized === '/appwrite.config.json' ||
    normalized === '/APPWRITE_DEPLOY.md' ||
    normalized === '/.env' ||
    normalized === '/.gitignore'
  ) {
    return new Response('Not Found', { status: 404 });
  }

  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return new Response('Not Found', { status: 404 });
  }

  return new Response(file);
}

export async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;

  // -------------------------------------------------------------------------
  // Browser Magic-Link Callback (GET /auth/verify?token=...)
  // -------------------------------------------------------------------------
  if (pathname === '/auth/verify' && method === 'GET') {
    const rawMagicToken = (url.searchParams.get('token') || '').trim();
    const auth = ensureDeviceSession(request, url);

    if (!rawMagicToken) {
      return Response.redirect(`${url.origin}/#profile`, 302);
    }

    const tokenHash = hashSecret(rawMagicToken);
    const record = db
      .query('SELECT * FROM email_verifications WHERE token_hash = ?')
      .get(tokenHash) as VerificationRecord | null;

    if (!record || record.consumed_at || new Date(record.expires_at).getTime() <= Date.now()) {
      const headers = new Headers({ Location: '/#profile?verify=expired' });
      if (auth.setCookieHeader) headers.append('Set-Cookie', auth.setCookieHeader);
      return new Response(null, { status: 302, headers });
    }

    const outcome = applyEmailVerification(record, auth);
    const headers = new Headers({ Location: `/#profile?verify=${outcome.action}` });
    if (auth.setCookieHeader) headers.append('Set-Cookie', auth.setCookieHeader);
    return new Response(null, { status: 302, headers });
  }

  // -------------------------------------------------------------------------
  // Public Geo / Routing Utilities (no user state required)
  // -------------------------------------------------------------------------
  if (pathname === '/api/geocode' && method === 'GET') {
    const query = (url.searchParams.get('q') || '').trim();
    if (query.length < 2) {
      return jsonResponse({ source: 'fallback', results: [] });
    }

    const cacheKey = query.toLowerCase();
    const cached = geocodeCache.get(cacheKey);
    if (cached) return jsonResponse(cached);

    const payload = (await geocodeAddress(query)) as { source: string; results: GeocodePlace[] };
    if (payload.results.length > 0) {
      geocodeCache.set(cacheKey, payload);
    }
    return jsonResponse(payload);
  }

  if (pathname === '/api/reverse-geocode' && method === 'GET') {
    const lat = Number(url.searchParams.get('lat'));
    const lng = Number(url.searchParams.get('lng'));
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return errorResponse('Invalid coordinates.');
    }

    const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    const cached = reverseGeocodeCache.get(cacheKey);
    if (cached) return jsonResponse(cached);

    const payload = (await reverseGeocodeCoords(lat, lng)) as {
      source: string;
      place: GeocodePlace | null;
    };
    if (payload.place) {
      reverseGeocodeCache.set(cacheKey, payload);
    }
    return jsonResponse(payload);
  }

  if (pathname === '/api/route-geometry' && method === 'GET') {
    const fromLat = Number(url.searchParams.get('fromLat'));
    const fromLng = Number(url.searchParams.get('fromLng'));
    const toLat = Number(url.searchParams.get('toLat'));
    const toLng = Number(url.searchParams.get('toLng'));
    const mode = String(url.searchParams.get('mode') || 'walk');

    if ([fromLat, fromLng, toLat, toLng].some((v) => Number.isNaN(v))) {
      return errorResponse('Invalid route coordinates.');
    }

    const profile = mapModeToOsrmProfile(mode);
    const cacheKey = `${profile}:${fromLat.toFixed(4)},${fromLng.toFixed(4)}->${toLat.toFixed(4)},${toLng.toFixed(4)}`;
    const cached = routeGeometryCache.get(cacheKey);
    if (cached) return jsonResponse(cached);

    try {
      const osrmUrl = `https://router.project-osrm.org/route/v1/${profile}/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`;
      const response = await fetch(osrmUrl, { signal: AbortSignal.timeout(2500) });
      if (!response.ok) throw new Error(`OSRM returned ${response.status}`);

      const data = (await response.json()) as {
        routes?: Array<{
          distance?: number;
          duration?: number;
          geometry?: { coordinates?: [number, number][] };
          legs?: Array<{
            steps?: Array<{
              duration?: number;
              distance?: number;
              name?: string;
              maneuver?: { type?: string; modifier?: string };
            }>;
          }>;
        }>;
      };
      const route = data.routes?.[0];
      const rawCoords = route?.geometry?.coordinates;
      if (!route || !rawCoords || rawCoords.length < 2) {
        throw new Error('OSRM returned empty geometry');
      }

      const latLngCoords: [number, number][] = rawCoords.map(([lng, lat]) => [lat, lng]);
      const distanceKm = route.distance ? Math.max(0.2, Math.round((route.distance / 1000) * 10) / 10) : undefined;
      const durationMin = route.duration ? Math.max(2, Math.round(route.duration / 60)) : undefined;
      const steps = route.legs?.[0]?.steps ? summarizeOsrmSteps(route.legs[0].steps) : undefined;

      const payload: RouteGeometryPayload = {
        source: 'osrm',
        coordinates: latLngCoords,
        distanceKm,
        durationMin,
        steps
      };
      routeGeometryCache.set(cacheKey, payload);
      return jsonResponse(payload);
    } catch {
      return jsonResponse({ source: 'fallback', coordinates: null });
    }
  }

  if (pathname === '/api/transit-route' && method === 'GET') {
    const fromLat = Number(url.searchParams.get('fromLat'));
    const fromLng = Number(url.searchParams.get('fromLng'));
    const toLat = Number(url.searchParams.get('toLat'));
    const toLng = Number(url.searchParams.get('toLng'));
    const fromName = (url.searchParams.get('fromName') || 'Origin').trim();
    const toName = (url.searchParams.get('toName') || 'Destination').trim();

    if ([fromLat, fromLng, toLat, toLng].some((v) => Number.isNaN(v))) {
      return errorResponse('Invalid route coordinates.');
    }

    const plan = planPublicTransitRoute(
      { name: fromName, lat: fromLat, lng: fromLng },
      { name: toName, lat: toLat, lng: toLng }
    );
    if (!plan) {
      return jsonResponse({ found: false, route: null });
    }
    return jsonResponse({ found: true, route: plan });
  }

  // -------------------------------------------------------------------------
  // Device-Session Authenticated API Routes
  // -------------------------------------------------------------------------
  if (pathname.startsWith('/api/')) {
    const auth = ensureDeviceSession(request, url);
    const { userId, tokenHash, setCookieHeader } = auth;

    if (pathname === '/api/state' && method === 'GET') {
      return jsonResponse(buildStatePayload(userId), 200, setCookieHeader);
    }

    // Request Passwordless Magic Link / 6-Digit Verification Code
    if (pathname === '/api/auth/request-link' && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return errorResponse('Please enter a valid email address.', 400, setCookieHeader);
      }

      const existingOwner = db
        .query('SELECT id FROM users WHERE email = ?')
        .get(email) as { id: string } | null;

      const rawMagicToken = generateRandomToken(24);
      const magicTokenHash = hashSecret(rawMagicToken);
      const code = generateSixDigitCode();
      const now = new Date();
      const expiresIso = new Date(now.getTime() + VERIFICATION_TTL_MINUTES * 60 * 1000).toISOString();

      db.query(
        `INSERT INTO email_verifications (token_hash, code, user_id, email, expires_at, consumed_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`
      ).run(magicTokenHash, code, userId, email, expiresIso, now.toISOString());

      const magicLinkUrl = `${url.origin}/auth/verify?token=${encodeURIComponent(rawMagicToken)}`;
      const delivery = await deliverMagicLinkEmail(email, code, magicLinkUrl);

      return jsonResponse(
        {
          delivery,
          email,
          existingAccount: Boolean(existingOwner && existingOwner.id !== userId),
          expiresInMinutes: VERIFICATION_TTL_MINUTES,
          ...(delivery === 'local' ? { verificationCode: code, magicLinkUrl } : {})
        },
        200,
        setCookieHeader
      );
    }

    // Verify 6-Digit Code or Magic Link Token
    if (pathname === '/api/auth/verify' && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const token = typeof body.token === 'string' ? body.token.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';

      let record: VerificationRecord | null = null;
      if (token) {
        record = db
          .query('SELECT * FROM email_verifications WHERE token_hash = ?')
          .get(hashSecret(token)) as VerificationRecord | null;
      } else if (email && code) {
        record = db
          .query(
            `SELECT * FROM email_verifications
             WHERE email = ? AND code = ? AND user_id = ? AND consumed_at IS NULL
             ORDER BY id DESC LIMIT 1`
          )
          .get(email, code, userId) as VerificationRecord | null;
      } else {
        return errorResponse('Provide a verification code or link token.', 400, setCookieHeader);
      }

      if (!record || record.consumed_at) {
        return errorResponse('Verification code is invalid or already used.', 400, setCookieHeader);
      }

      if (new Date(record.expires_at).getTime() <= Date.now()) {
        return errorResponse('Verification code expired. Please request a new one.', 410, setCookieHeader);
      }

      const outcome = applyEmailVerification(record, auth);
      return jsonResponse(
        {
          action: outcome.action,
          mergedTripsCount: outcome.mergedTripsCount,
          state: buildStatePayload(outcome.finalUserId)
        },
        200,
        setCookieHeader
      );
    }

    // Discard Anonymous Guest Account (or Sign Out This Device for Saved Accounts)
    if ((pathname === '/api/auth/discard' || pathname === '/api/reset') && method === 'POST') {
      const currentUser = db.query('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
      let discardedKind: 'guest' | 'signed_out' = 'guest';

      if (currentUser.is_anonymous) {
        db.query('DELETE FROM users WHERE id = ?').run(userId);
        discardedKind = 'guest';
      } else {
        db.query('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
        discardedKind = 'signed_out';
      }

      const fresh = createAnonymousAccount(parseDeviceLabel(request));
      const newCookie = buildSessionCookieHeader(fresh.rawToken, url.protocol === 'https:');
      return jsonResponse(
        {
          discardedKind,
          state: buildStatePayload(fresh.userId)
        },
        200,
        newCookie
      );
    }

    // Active Trip Persistence (per user)
    if (pathname === '/api/active-trip' && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      if (!body.origin || !body.destination || !body.mode) {
        return errorResponse('Missing active trip payload.', 400, setCookieHeader);
      }

      const now = new Date().toISOString();
      const origin = body.origin as { lat?: number; lng?: number };
      const distanceKm = Number(body.distanceKm) || 1;
      const startedVia = body.startedVia === 'gate' ? 'gate' : 'app';

      db.query(
        `INSERT INTO active_trips (
          user_id, origin_json, destination_json, mode_json, distance_km,
          started_via, started_at, progress_fraction, last_lat, last_lng
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0.05, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          origin_json = excluded.origin_json,
          destination_json = excluded.destination_json,
          mode_json = excluded.mode_json,
          distance_km = excluded.distance_km,
          started_via = excluded.started_via,
          started_at = excluded.started_at,
          progress_fraction = 0.05,
          last_lat = excluded.last_lat,
          last_lng = excluded.last_lng`
      ).run(
        userId,
        JSON.stringify(body.origin),
        JSON.stringify(body.destination),
        JSON.stringify(body.mode),
        distanceKm,
        startedVia,
        now,
        typeof origin.lat === 'number' ? origin.lat : null,
        typeof origin.lng === 'number' ? origin.lng : null
      );

      return jsonResponse({ state: buildStatePayload(userId) }, 201, setCookieHeader);
    }

    if (pathname === '/api/active-trip' && method === 'PATCH') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const progress =
        typeof body.progressFraction === 'number'
          ? Math.min(1, Math.max(0, body.progressFraction))
          : null;
      const lat = typeof body.lat === 'number' ? body.lat : null;
      const lng = typeof body.lng === 'number' ? body.lng : null;

      if (progress !== null) {
        db.query(
          'UPDATE active_trips SET progress_fraction = ?, last_lat = COALESCE(?, last_lat), last_lng = COALESCE(?, last_lng) WHERE user_id = ?'
        ).run(progress, lat, lng, userId);
      }

      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    if (pathname === '/api/active-trip' && method === 'DELETE') {
      db.query('DELETE FROM active_trips WHERE user_id = ?').run(userId);
      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    // Complete a Trip (per user)
    if (pathname === '/api/trips' && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const originId = String(body.originId || '').trim();
      const originName = String(body.originName || '').trim();
      const destinationId = String(body.destinationId || '').trim();
      const destinationName = String(body.destinationName || '').trim();
      const mode = String(body.mode || '').trim();
      const startedVia = body.startedVia === 'gate' ? 'gate' : 'app';

      const distanceKm = Number(body.distanceKm);
      const durationMin = Math.round(Number(body.durationMin));
      const costEur = Number(body.costEur);
      const co2Kg = Number(body.co2Kg);
      const co2SavedKg = Number(body.co2SavedKg);
      const pointsEarned = Math.max(0, Math.round(Number(body.pointsEarned)));

      if (!originId || !destinationId || !mode || Number.isNaN(distanceKm) || Number.isNaN(durationMin)) {
        return errorResponse('Missing or invalid trip fields.', 400, setCookieHeader);
      }

      const now = new Date().toISOString();
      const weekWindow = getCurrentWeekWindow();

      const { tripId: createdTripId, completedChallenges } = db.transaction(() => {
        const tripResult = db
          .query(
            `INSERT INTO trips (
              user_id, origin_id, origin_name, destination_id, destination_name,
              mode, distance_km, duration_min, cost_eur, co2_kg, co2_saved_kg,
              points_earned, feedback, started_via, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
          )
          .run(
            userId,
            originId,
            originName,
            destinationId,
            destinationName,
            mode,
            distanceKm,
            durationMin,
            costEur,
            co2Kg,
            co2SavedKg,
            pointsEarned,
            startedVia,
            now
          );

        const tripId = Number(tripResult.lastInsertRowid);
        const user = db.query('SELECT wallet_points FROM users WHERE id = ?').get(userId) as {
          wallet_points: number;
        };
        let runningBalance = user.wallet_points + pointsEarned;

        db.query('UPDATE users SET wallet_points = ?, updated_at = ? WHERE id = ?').run(
          runningBalance,
          now,
          userId
        );
        db.query('DELETE FROM active_trips WHERE user_id = ?').run(userId);

        if (pointsEarned > 0) {
          db.query(
            `INSERT INTO points_ledger (user_id, delta, balance_after, kind, description, trip_id, created_at)
             VALUES (?, ?, ?, 'trip_earned', ?, ?, ?)`
          ).run(userId, pointsEarned, runningBalance, `${originName} → ${destinationName}`, tripId, now);
        }

        const newlyCompleted: Array<{ id: string; title: string; bonusPoints: number }> = [];

        if (mode !== 'car') {
          const joinedChallenges = db
            .query(
              `SELECT
                 c.id,
                 c.title,
                 c.mode_filter,
                 c.target_trips,
                 c.bonus_points,
                 uc.user_trips,
                 uc.bonus_awarded
               FROM user_challenges uc
               JOIN challenges c ON c.id = uc.challenge_id
               WHERE uc.user_id = ? AND uc.week_key = ? AND uc.joined = 1`
            )
            .all(userId, weekWindow.weekKey) as Array<{
            id: string;
            title: string;
            mode_filter: string;
            target_trips: number;
            bonus_points: number;
            user_trips: number;
            bonus_awarded: number;
          }>;

          for (const challenge of joinedChallenges) {
            const matches =
              challenge.mode_filter === 'green' ||
              (challenge.mode_filter === 'bike' && mode === 'bike') ||
              (challenge.mode_filter === 'transit' && (mode === 'rail' || mode === 'metro'));

            if (!matches) continue;

            const nextTrips = challenge.user_trips + 1;
            const justCompleted = nextTrips >= challenge.target_trips && !challenge.bonus_awarded;

            if (justCompleted) {
              db.query(
                `UPDATE user_challenges
                 SET user_trips = ?, completed_at = ?, bonus_awarded = 1
                 WHERE user_id = ? AND challenge_id = ? AND week_key = ?`
              ).run(nextTrips, now, userId, challenge.id, weekWindow.weekKey);

              runningBalance += challenge.bonus_points;
              db.query('UPDATE users SET wallet_points = ?, updated_at = ? WHERE id = ?').run(
                runningBalance,
                now,
                userId
              );
              db.query(
                `INSERT INTO points_ledger (user_id, delta, balance_after, kind, description, trip_id, created_at)
                 VALUES (?, ?, ?, 'challenge_bonus', ?, ?, ?)`
              ).run(
                userId,
                challenge.bonus_points,
                runningBalance,
                `Challenge completed: ${challenge.title}`,
                tripId,
                now
              );

              newlyCompleted.push({
                id: challenge.id,
                title: challenge.title,
                bonusPoints: challenge.bonus_points
              });
            } else {
              db.query(
                `UPDATE user_challenges
                 SET user_trips = ?
                 WHERE user_id = ? AND challenge_id = ? AND week_key = ?`
              ).run(nextTrips, userId, challenge.id, weekWindow.weekKey);
            }
          }
        }

        return { tripId, completedChallenges: newlyCompleted };
      })();

      return jsonResponse(
        { tripId: createdTripId, completedChallenges, state: buildStatePayload(userId) },
        201,
        setCookieHeader
      );
    }

    const feedbackMatch = pathname.match(/^\/api\/trips\/(\d+)\/feedback$/);
    if (feedbackMatch && method === 'POST') {
      const tripId = Number(feedbackMatch[1]);
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const feedback = body.feedback === 'positive' || body.feedback === 'negative' ? body.feedback : null;
      if (!feedback) {
        return errorResponse('Feedback must be positive or negative.', 400, setCookieHeader);
      }

      db.query('UPDATE trips SET feedback = ? WHERE id = ? AND user_id = ?').run(
        feedback,
        tripId,
        userId
      );
      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    // Rewards & Vouchers (per user)
    if (pathname === '/api/rewards/redeem' && method === 'POST') {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        // Default featured reward
      }

      const rewardId =
        typeof body.rewardId === 'string' && body.rewardId.trim()
          ? body.rewardId.trim()
          : 'rail-credit-5';
      const reward = getRewardById(rewardId);
      if (!reward) {
        return errorResponse('Reward offer not found.', 404, setCookieHeader);
      }

      const now = new Date().toISOString();
      const user = db.query('SELECT wallet_points FROM users WHERE id = ?').get(userId) as {
        wallet_points: number;
      };

      if (user.wallet_points < reward.pointsCost) {
        return errorResponse('Not enough points to redeem this reward.', 409, setCookieHeader);
      }

      const pointsCost = reward.pointsCost;
      const voucherCode = `VRD-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Date.now()
        .toString()
        .slice(-4)}`;

      const redemption = db.transaction(() => {
        const newBalance = user.wallet_points - pointsCost;
        db.query('UPDATE users SET wallet_points = ?, updated_at = ? WHERE id = ?').run(
          newBalance,
          now,
          userId
        );

        db.query(
          `INSERT INTO points_ledger (user_id, delta, balance_after, kind, description, trip_id, created_at)
           VALUES (?, ?, ?, 'reward_redeemed', ?, NULL, ?)`
        ).run(userId, -pointsCost, newBalance, reward.title, now);

        const res = db
          .query(
            `INSERT INTO redemptions (user_id, reward_id, reward_title, points_spent, voucher_code, status, redeemed_at)
             VALUES (?, ?, ?, ?, ?, 'active', ?)`
          )
          .run(userId, reward.id, reward.title, pointsCost, voucherCode, now);

        return {
          id: Number(res.lastInsertRowid),
          rewardId: reward.id,
          rewardTitle: reward.title,
          pointsSpent: pointsCost,
          voucherCode,
          status: 'active',
          redeemedAt: now
        };
      })();

      return jsonResponse({ redemption, state: buildStatePayload(userId) }, 201, setCookieHeader);
    }

    const voucherUseMatch = pathname.match(/^\/api\/rewards\/vouchers\/(\d+)\/use$/);
    if (voucherUseMatch && method === 'POST') {
      const voucherId = Number(voucherUseMatch[1]);
      const existing = db
        .query('SELECT id FROM redemptions WHERE id = ? AND user_id = ?')
        .get(voucherId, userId) as { id: number } | null;

      if (!existing) {
        return errorResponse('Voucher not found.', 404, setCookieHeader);
      }

      const now = new Date().toISOString();
      db.query("UPDATE redemptions SET status = 'used', used_at = ? WHERE id = ? AND user_id = ?").run(
        now,
        voucherId,
        userId
      );
      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    // Challenges (per-user weekly opt-in; preserves progress & bonus flags across leave/rejoin)
    const challengeMatch = pathname.match(/^\/api\/challenges\/([a-z0-9-]+)\/toggle$/);
    if (challengeMatch && method === 'POST') {
      const challengeId = challengeMatch[1];
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        // Optional toggle
      }

      const challenge = db.query('SELECT id FROM challenges WHERE id = ?').get(challengeId);
      if (!challenge) {
        return errorResponse('Challenge not found.', 404, setCookieHeader);
      }

      const { weekKey } = getCurrentWeekWindow();
      const existingUc = db
        .query(
          'SELECT joined FROM user_challenges WHERE user_id = ? AND challenge_id = ? AND week_key = ?'
        )
        .get(userId, challengeId, weekKey) as { joined: number } | null;

      const nextJoined =
        typeof body.joined === 'boolean' ? (body.joined ? 1 : 0) : existingUc?.joined ? 0 : 1;

      db.query(
        `INSERT INTO user_challenges (user_id, challenge_id, week_key, joined, user_trips, completed_at, bonus_awarded)
         VALUES (?, ?, ?, ?, 0, NULL, 0)
         ON CONFLICT(user_id, challenge_id, week_key) DO UPDATE SET joined = excluded.joined`
      ).run(userId, challengeId, weekKey, nextJoined);

      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    // Handle Availability Check
    if (pathname === '/api/handles/check' && method === 'GET') {
      const normalized = normalizeHandle(url.searchParams.get('handle') || '');
      const check = validateHandle(normalized);
      if (!check.valid) {
        return jsonResponse(
          { normalized, valid: false, available: false, reason: check.reason },
          200,
          setCookieHeader
        );
      }

      const owner = db
        .query('SELECT id FROM users WHERE handle = ?')
        .get(normalized) as { id: string } | null;
      const available = !owner || owner.id === userId;

      return jsonResponse(
        {
          normalized,
          handle: `@${normalized}`,
          valid: true,
          available,
          ...(available ? {} : { reason: 'That handle is already taken.' })
        },
        200,
        setCookieHeader
      );
    }

    // Look Up a Real Verdant User by Exact @handle
    if (pathname === '/api/users/lookup' && method === 'GET') {
      const normalized = normalizeHandle(url.searchParams.get('handle') || '');
      const check = validateHandle(normalized);
      if (!check.valid) {
        return jsonResponse({ found: false, reason: check.reason }, 200, setCookieHeader);
      }

      const target = db
        .query('SELECT id, name, handle, is_discoverable FROM users WHERE handle = ?')
        .get(normalized) as {
        id: string;
        name: string;
        handle: string;
        is_discoverable: number;
      } | null;

      if (!target) {
        return jsonResponse({ found: false }, 200, setCookieHeader);
      }

      if (target.id === userId) {
        const weekWindow = getCurrentWeekWindow();
        const selfPts = db
          .query(
            `SELECT COALESCE(SUM(points_earned), 0) AS pts
             FROM trips WHERE user_id = ? AND created_at >= ? AND created_at <= ?`
          )
          .get(userId, weekWindow.startIso, weekWindow.endIso) as { pts: number };

        return jsonResponse(
          {
            found: true,
            relationship: 'self',
            friendshipId: null,
            user: {
              id: target.id,
              name: target.name,
              handle: `@${target.handle}`,
              weeklyPoints: selfPts.pts
            }
          },
          200,
          setCookieHeader
        );
      }

      const pairKey = buildFriendshipPairKey(userId, target.id);
      const existing = db
        .query('SELECT * FROM friendships WHERE pair_key = ?')
        .get(pairKey) as FriendshipRow | null;

      // Respect privacy: hide non-discoverable accounts unless a friendship/request already exists
      if (!target.is_discoverable && !existing) {
        return jsonResponse({ found: false }, 200, setCookieHeader);
      }

      const weekWindow = getCurrentWeekWindow();
      const targetPts = db
        .query(
          `SELECT COALESCE(SUM(points_earned), 0) AS pts
           FROM trips WHERE user_id = ? AND created_at >= ? AND created_at <= ?`
        )
        .get(target.id, weekWindow.startIso, weekWindow.endIso) as { pts: number };

      let relationship: 'none' | 'friends' | 'outgoing_pending' | 'incoming_pending' = 'none';
      if (existing) {
        if (existing.status === 'accepted') {
          relationship = 'friends';
        } else if (existing.requester_id === userId) {
          relationship = 'outgoing_pending';
        } else {
          relationship = 'incoming_pending';
        }
      }

      return jsonResponse(
        {
          found: true,
          relationship,
          friendshipId: existing ? existing.id : null,
          user: {
            id: target.id,
            name: target.name,
            handle: `@${target.handle}`,
            weeklyPoints: targetPts.pts
          }
        },
        200,
        setCookieHeader
      );
    }

    // Send a Two-Way Friend Request by @handle (awaits approval; auto-accepts if inverse request exists)
    if ((pathname === '/api/friends/request' || pathname === '/api/friends') && method === 'POST') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const normalized = normalizeHandle(typeof body.handle === 'string' ? body.handle : '');
      const check = validateHandle(normalized);
      if (!check.valid) {
        return errorResponse(check.reason || 'Please enter a valid @handle.', 400, setCookieHeader);
      }

      const target = db
        .query('SELECT id, name, handle, is_discoverable FROM users WHERE handle = ?')
        .get(normalized) as {
        id: string;
        name: string;
        handle: string;
        is_discoverable: number;
      } | null;

      if (!target) {
        return errorResponse(`No Verdant user found with handle @${normalized}.`, 404, setCookieHeader);
      }

      if (target.id === userId) {
        return errorResponse('You cannot send a friend request to yourself.', 400, setCookieHeader);
      }

      const pairKey = buildFriendshipPairKey(userId, target.id);
      const existing = db
        .query('SELECT * FROM friendships WHERE pair_key = ?')
        .get(pairKey) as FriendshipRow | null;

      if (!target.is_discoverable && !existing) {
        return errorResponse(`No Verdant user found with handle @${normalized}.`, 404, setCookieHeader);
      }

      const now = new Date().toISOString();

      if (existing) {
        if (existing.status === 'accepted') {
          return errorResponse(`@${target.handle} is already in your circle.`, 409, setCookieHeader);
        }
        if (existing.requester_id === userId) {
          return errorResponse(`Friend request to @${target.handle} is already pending.`, 409, setCookieHeader);
        }

        // Target already sent us a pending request, so auto-accept it
        db.query("UPDATE friendships SET status = 'accepted', responded_at = ? WHERE id = ?").run(
          now,
          existing.id
        );
        return jsonResponse(
          { status: 'accepted', friendshipId: existing.id, state: buildStatePayload(userId) },
          200,
          setCookieHeader
        );
      }

      const insertRes = db
        .query(
          `INSERT INTO friendships (requester_id, addressee_id, pair_key, status, created_at, responded_at)
           VALUES (?, ?, ?, 'pending', ?, NULL)`
        )
        .run(userId, target.id, pairKey, now);

      return jsonResponse(
        {
          status: 'pending',
          requestId: Number(insertRes.lastInsertRowid),
          state: buildStatePayload(userId)
        },
        201,
        setCookieHeader
      );
    }

    // Accept an Incoming Friend Request
    const acceptRequestMatch = pathname.match(/^\/api\/friends\/requests\/(\d+)\/accept$/);
    if (acceptRequestMatch && method === 'POST') {
      const requestId = Number(acceptRequestMatch[1]);
      const existing = db
        .query("SELECT * FROM friendships WHERE id = ? AND addressee_id = ? AND status = 'pending'")
        .get(requestId, userId) as FriendshipRow | null;

      if (!existing) {
        return errorResponse('Friend request not found.', 404, setCookieHeader);
      }

      const now = new Date().toISOString();
      db.query("UPDATE friendships SET status = 'accepted', responded_at = ? WHERE id = ?").run(
        now,
        requestId
      );
      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    // Decline Incoming Request / Cancel Outgoing Request / Remove Accepted Friend
    const declineRequestMatch = pathname.match(/^\/api\/friends\/requests\/(\d+)\/decline$/);
    if (declineRequestMatch && method === 'POST') {
      const requestId = Number(declineRequestMatch[1]);
      db.query('DELETE FROM friendships WHERE id = ? AND (requester_id = ? OR addressee_id = ?)').run(
        requestId,
        userId,
        userId
      );
      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    const friendDeleteMatch = pathname.match(/^\/api\/friends\/(\d+)$/);
    if (friendDeleteMatch && method === 'DELETE') {
      const friendshipId = Number(friendDeleteMatch[1]);
      db.query('DELETE FROM friendships WHERE id = ? AND (requester_id = ? OR addressee_id = ?)').run(
        friendshipId,
        userId,
        userId
      );
      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    // Profile Update (display name, unique @handle, discoverability & onboarding)
    if (pathname === '/api/profile' && method === 'PATCH') {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return errorResponse('Invalid JSON payload.', 400, setCookieHeader);
      }

      const existing = db.query('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
      const nextName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 32)
          : existing.name;

      let nextHandle = existing.handle;
      if (typeof body.handle === 'string' && body.handle.trim()) {
        const normalized = normalizeHandle(body.handle);
        const check = validateHandle(normalized);
        if (!check.valid) {
          return errorResponse(check.reason || 'Invalid handle.', 400, setCookieHeader);
        }
        const conflict = db
          .query('SELECT id FROM users WHERE handle = ? AND id != ?')
          .get(normalized, userId);
        if (conflict) {
          return errorResponse(`@${normalized} is already taken. Try another handle.`, 409, setCookieHeader);
        }
        nextHandle = normalized;
      }

      const nextDiscoverable =
        typeof body.isDiscoverable === 'boolean'
          ? body.isDiscoverable
            ? 1
            : 0
          : existing.is_discoverable;

      const nextOnboarding =
        typeof body.onboardingCompleted === 'boolean'
          ? body.onboardingCompleted
            ? 1
            : 0
          : existing.onboarding_completed;

      const now = new Date().toISOString();

      db.query(
        `UPDATE users
         SET name = ?, handle = ?, is_discoverable = ?, onboarding_completed = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextName, nextHandle, nextDiscoverable, nextOnboarding, now, userId);

      return jsonResponse({ state: buildStatePayload(userId) }, 200, setCookieHeader);
    }

    return errorResponse('Not Found', 404, setCookieHeader);
  }

  // -------------------------------------------------------------------------
  // Static Frontend Assets & Entry Point
  // -------------------------------------------------------------------------
  return serveStaticFile(pathname);
}

if (import.meta.main) {
  const server = Bun.serve({
    port: PORT,
    fetch: handleRequest
  });
  console.log(`Verdant server listening on http://localhost:${server.port}`);
}
