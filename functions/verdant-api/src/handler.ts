import type { DocRecord, DocStore } from './dbAdapter.ts';
import {
  SESSION_TTL_SECONDS,
  VERIFICATION_TTL_MINUTES,
  buildFriendshipPairKey,
  createAnonymousAccount,
  deleteUserCascade,
  ensureChallengesSeeded,
  generateRandomToken,
  generateSixDigitCode,
  getCurrentWeekWindow,
  getRewardById,
  getUserState,
  hashSecret,
  mergeAnonymousUserIntoAccount,
  normalizeHandle,
  resolveSessionByRawToken,
  validateHandle
} from './store.ts';
import { planPublicTransitRoute } from './transit/transitRouter.js';
import { geocodeAddress, reverseGeocodeCoords } from './transit/geocoding.js';

const DEVICE_COOKIE_NAME = 'verdant_device';

export interface HandlerEnv {
  cartoApiKey?: string;
  resendApiKey?: string;
  fromEmail?: string;
  siteUrl?: string;
  allowedOrigin?: string;
}

export interface IncomingHttp {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  bodyText: string;
  originUrl: string;
}

export interface OutgoingHttp {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  isJson: boolean;
}

function getHeader(headers: Record<string, string>, name: string): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === lower) return String(v || '');
  }
  return '';
}

function parseCookie(headers: Record<string, string>, cookieName: string): string | null {
  const cookieHeader = getHeader(headers, 'cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [rawKey, ...rest] = part.trim().split('=');
    if (rawKey === cookieName) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

function parseDeviceLabel(headers: Record<string, string>): string {
  const ua = getHeader(headers, 'user-agent');
  if (/iPhone|iPad/i.test(ua)) return 'iOS Safari';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Firefox/i.test(ua)) return 'Firefox';
  if (/Edg/i.test(ua)) return 'Edge';
  if (/Chrome/i.test(ua)) return 'Chrome';
  if (/Safari/i.test(ua)) return 'Safari';
  return 'Web browser';
}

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
  rawSteps: Array<{
    duration?: number;
    distance?: number;
    name?: string;
    maneuver?: { type?: string; modifier?: string };
  }>
) {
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
    duration:
      idx === picked.length - 1 && (step.duration || 0) < 30
        ? 'Arrival'
        : formatStepDuration(step.duration || 60),
    highlighted: idx === longestIdx
  }));
}

function normalizeOriginUrl(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '*') return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function buildCorsHeaders(
  reqHeaders: Record<string, string>,
  env: HandlerEnv
): Record<string, string> {
  const reqOrigin = normalizeOriginUrl(getHeader(reqHeaders, 'origin'));
  const rawConfigured = (env.allowedOrigin || env.siteUrl || '').trim();
  const configuredList = rawConfigured
    .split(',')
    .map((entry) => normalizeOriginUrl(entry))
    .filter(Boolean);

  let allowOrigin = reqOrigin || '*';
  if (configuredList.length > 0) {
    if (configuredList.includes('*')) {
      allowOrigin = '*';
    } else if (reqOrigin && configuredList.includes(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else {
      allowOrigin = configuredList[0];
    }
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Verdant-Device-Token',
    'Access-Control-Expose-Headers': 'X-Verdant-Device-Token',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store'
  };
  if (allowOrigin !== '*') {
    headers['Vary'] = 'Origin';
  }
  return headers;
}

function parseJsonBody(bodyText: string): Record<string, unknown> | null {
  if (!bodyText || !bodyText.trim()) return {};
  try {
    return JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function deliverMagicLinkEmail(
  env: HandlerEnv,
  email: string,
  code: string,
  magicLinkUrl: string
): Promise<'email' | 'local'> {
  if (env.resendApiKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.resendApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: env.fromEmail || 'Verdant <onboarding@resend.dev>',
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

export function createAppwriteHandler(store: DocStore, env: HandlerEnv = {}) {
  const cartoApiKey = env.cartoApiKey || '';

  async function ensureDeviceSession(req: IncomingHttp) {
    const rawHeaderToken = getHeader(req.headers, 'x-verdant-device-token').trim();
    const rawCookieToken = parseCookie(req.headers, DEVICE_COOKIE_NAME);
    const rawToken = rawHeaderToken || rawCookieToken;

    if (rawToken) {
      const resolved = await resolveSessionByRawToken(store, rawToken);
      if (resolved) {
        return {
          userId: resolved.user.$id,
          sessionId: resolved.session.$id,
          mintedToken: null as string | null
        };
      }
    }

    const created = await createAnonymousAccount(store, parseDeviceLabel(req.headers));
    return {
      userId: created.userId,
      sessionId: created.sessionId,
      mintedToken: created.rawToken
    };
  }

  async function applyEmailVerification(
    record: DocRecord,
    currentUserId: string,
    currentSessionId: string
  ): Promise<{ finalUserId: string; action: 'upgraded' | 'merged' | 'switched'; mergedTripsCount: number }> {
    const nowIso = new Date().toISOString();
    await store.update('email_verifications', record.$id, { consumed_at: nowIso });

    const email = String(record.email);
    const existingOwners = await store.list('users', {
      filters: [{ field: 'email', op: 'eq', value: email }],
      limit: 1
    });
    const existingOwner = existingOwners[0] || null;
    const currentUser = await store.get('users', currentUserId);
    if (!currentUser) throw new Error('Current user not found');

    if (existingOwner && existingOwner.$id !== currentUser.$id) {
      if (Boolean(currentUser.is_anonymous)) {
        const merged = await mergeAnonymousUserIntoAccount(
          store,
          currentUser.$id,
          existingOwner.$id,
          currentSessionId
        );
        return {
          finalUserId: existingOwner.$id,
          action: 'merged',
          mergedTripsCount: merged.mergedTripsCount
        };
      }

      await store.update('sessions', currentSessionId, {
        user_id: existingOwner.$id,
        last_seen_at: nowIso
      });
      return {
        finalUserId: existingOwner.$id,
        action: 'switched',
        mergedTripsCount: 0
      };
    }

    // If clicked in a different browser than the one that requested it, upgrade the original requester
    const requesterId = String(record.user_id);
    if (!existingOwner && requesterId !== currentUser.$id) {
      const requester = await store.get('users', requesterId);
      if (requester) {
        await store.update('users', requester.$id, {
          email,
          is_anonymous: false,
          onboarding_completed: true,
          updated_at: nowIso
        });
        let mergedTripsCount = 0;
        if (Boolean(currentUser.is_anonymous)) {
          const merged = await mergeAnonymousUserIntoAccount(
            store,
            currentUser.$id,
            requester.$id,
            currentSessionId
          );
          mergedTripsCount = merged.mergedTripsCount;
        } else {
          await store.update('sessions', currentSessionId, {
            user_id: requester.$id,
            last_seen_at: nowIso
          });
        }
        return {
          finalUserId: requester.$id,
          action: mergedTripsCount > 0 ? 'merged' : 'upgraded',
          mergedTripsCount
        };
      }
    }

    await store.update('users', currentUser.$id, {
      email,
      is_anonymous: false,
      onboarding_completed: true,
      updated_at: nowIso
    });
    return {
      finalUserId: currentUser.$id,
      action: 'upgraded',
      mergedTripsCount: 0
    };
  }

  return async function handleHttp(req: IncomingHttp): Promise<OutgoingHttp> {
    const method = req.method.toUpperCase();
    const pathname = req.path || '/';
    const cors = buildCorsHeaders(req.headers, env);

    const json = (
      body: unknown,
      status = 200,
      mintedToken: string | null = null,
      extraHeaders: Record<string, string> = {}
    ): OutgoingHttp => {
      const headers: Record<string, string> = {
        ...cors,
        'Content-Type': 'application/json; charset=utf-8',
        ...extraHeaders
      };
      if (mintedToken) {
        headers['X-Verdant-Device-Token'] = mintedToken;
        const secure = req.originUrl.startsWith('https:') ? '; Secure' : '';
        headers['Set-Cookie'] =
          `${DEVICE_COOKIE_NAME}=${encodeURIComponent(mintedToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
      }
      return { status, headers, body, isJson: true };
    };

    const fail = (message: string, status = 400, mintedToken: string | null = null) =>
      json({ error: message }, status, mintedToken);

    if (method === 'OPTIONS') {
      return { status: 200, headers: cors, body: '', isJson: false };
    }

    if (pathname === '/' || pathname === '/health') {
      return json({ ok: true, service: 'verdant-api' });
    }

    // Public routing utilities (no auth required)
    if (pathname === '/api/geocode' && method === 'GET') {
      const query = (req.query.q || '').trim();
      if (query.length < 2) {
        return json({ source: 'fallback', results: [] });
      }
      return json(await geocodeAddress(query));
    }

    if (pathname === '/api/reverse-geocode' && method === 'GET') {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      if (Number.isNaN(lat) || Number.isNaN(lng)) {
        return fail('Invalid coordinates.');
      }
      return json(await reverseGeocodeCoords(lat, lng));
    }

    if (pathname === '/api/route-geometry' && method === 'GET') {
      const fromLat = Number(req.query.fromLat);
      const fromLng = Number(req.query.fromLng);
      const toLat = Number(req.query.toLat);
      const toLng = Number(req.query.toLng);
      const mode = String(req.query.mode || 'walk');
      if ([fromLat, fromLng, toLat, toLng].some((v) => Number.isNaN(v))) {
        return fail('Invalid route coordinates.');
      }
      const profile = mapModeToOsrmProfile(mode);
      try {
        const osrmUrl = `https://router.project-osrm.org/route/v1/${profile}/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`;
        const response = await fetch(osrmUrl, { signal: AbortSignal.timeout(2500) });
        if (!response.ok) throw new Error(`OSRM ${response.status}`);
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
        if (!route || !rawCoords || rawCoords.length < 2) throw new Error('Empty OSRM route');
        return json({
          source: 'osrm',
          coordinates: rawCoords.map(([lng, lat]) => [lat, lng]),
          distanceKm: route.distance ? Math.max(0.2, Math.round((route.distance / 1000) * 10) / 10) : undefined,
          durationMin: route.duration ? Math.max(2, Math.round(route.duration / 60)) : undefined,
          steps: route.legs?.[0]?.steps ? summarizeOsrmSteps(route.legs[0].steps) : undefined
        });
      } catch {
        return json({ source: 'fallback', coordinates: null });
      }
    }

    if (pathname === '/api/transit-route' && method === 'GET') {
      const fromLat = Number(req.query.fromLat);
      const fromLng = Number(req.query.fromLng);
      const toLat = Number(req.query.toLat);
      const toLng = Number(req.query.toLng);
      if ([fromLat, fromLng, toLat, toLng].some((v) => Number.isNaN(v))) {
        return fail('Invalid route coordinates.');
      }
      const plan = planPublicTransitRoute(
        { name: (req.query.fromName || 'Origin').trim(), lat: fromLat, lng: fromLng },
        { name: (req.query.toName || 'Destination').trim(), lat: toLat, lng: toLng }
      );
      return json({ found: Boolean(plan), route: plan });
    }

    // Authenticated device-session routes
    const auth = await ensureDeviceSession(req);
    const { userId, sessionId, mintedToken } = auth;

    if (pathname === '/api/state' && method === 'GET') {
      return json(await getUserState(store, userId, cartoApiKey), 200, mintedToken);
    }

    if (pathname === '/api/auth/request-link' && method === 'POST') {
      const body = parseJsonBody(req.bodyText);
      if (!body) return fail('Invalid JSON payload.', 400, mintedToken);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return fail('Please enter a valid email address.', 400, mintedToken);
      }

      const existingOwners = await store.list('users', {
        filters: [{ field: 'email', op: 'eq', value: email }],
        limit: 1
      });
      const existingOwner = existingOwners[0] || null;

      const rawMagicToken = generateRandomToken(24);
      const magicTokenHash = hashSecret(rawMagicToken);
      const code = generateSixDigitCode();
      const now = new Date();
      const expiresIso = new Date(now.getTime() + VERIFICATION_TTL_MINUTES * 60 * 1000).toISOString();

      await store.create('email_verifications', null, {
        token_hash: magicTokenHash,
        code,
        user_id: userId,
        email,
        expires_at: expiresIso,
        consumed_at: null,
        created_at: now.toISOString()
      });

      const siteBase = (env.siteUrl || getHeader(req.headers, 'origin') || req.originUrl).replace(/\/+$/, '');
      const magicLinkUrl = `${siteBase}/#profile?magicToken=${encodeURIComponent(rawMagicToken)}`;
      const delivery = await deliverMagicLinkEmail(env, email, code, magicLinkUrl);

      return json(
        {
          delivery,
          email,
          existingAccount: Boolean(existingOwner && existingOwner.$id !== userId),
          expiresInMinutes: VERIFICATION_TTL_MINUTES,
          ...(delivery === 'local' ? { verificationCode: code, magicLinkUrl } : {})
        },
        200,
        mintedToken
      );
    }

    if (pathname === '/api/auth/verify' && method === 'POST') {
      const body = parseJsonBody(req.bodyText);
      if (!body) return fail('Invalid JSON payload.', 400, mintedToken);
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';

      let record: DocRecord | null = null;
      if (token) {
        const matches = await store.list('email_verifications', {
          filters: [{ field: 'token_hash', op: 'eq', value: hashSecret(token) }],
          limit: 1
        });
        record = matches[0] || null;
      } else if (email && code) {
        const matches = await store.list('email_verifications', {
          filters: [
            { field: 'email', op: 'eq', value: email },
            { field: 'code', op: 'eq', value: code },
            { field: 'user_id', op: 'eq', value: userId }
          ],
          orderDesc: 'created_at',
          limit: 5
        });
        record = matches.find((m) => !m.consumed_at) || null;
      } else {
        return fail('Provide a verification code or link token.', 400, mintedToken);
      }

      if (!record || record.consumed_at) {
        return fail('Verification code is invalid or already used.', 400, mintedToken);
      }
      if (new Date(String(record.expires_at)).getTime() <= Date.now()) {
        return fail('Verification code expired. Please request a new one.', 410, mintedToken);
      }

      const outcome = await applyEmailVerification(record, userId, sessionId);
      return json(
        {
          action: outcome.action,
          mergedTripsCount: outcome.mergedTripsCount,
          state: await getUserState(store, outcome.finalUserId, cartoApiKey)
        },
        200,
        mintedToken
      );
    }

    if ((pathname === '/api/auth/discard' || pathname === '/api/reset') && method === 'POST') {
      const currentUser = await store.get('users', userId);
      let discardedKind: 'guest' | 'signed_out' = 'guest';

      if (currentUser && Boolean(currentUser.is_anonymous)) {
        await deleteUserCascade(store, userId);
        discardedKind = 'guest';
      } else {
        await store.delete('sessions', sessionId);
        discardedKind = 'signed_out';
      }

      const fresh = await createAnonymousAccount(store, parseDeviceLabel(req.headers));
      return json(
        {
          discardedKind,
          state: await getUserState(store, fresh.userId, cartoApiKey)
        },
        200,
        fresh.rawToken
      );
    }

    // Active Trip Persistence
    if (pathname === '/api/active-trip' && method === 'POST') {
      const body = parseJsonBody(req.bodyText);
      if (!body || !body.origin || !body.destination || !body.mode) {
        return fail('Missing active trip payload.', 400, mintedToken);
      }
      const now = new Date().toISOString();
      const origin = body.origin as { lat?: number; lng?: number };
      const payload = {
        user_id: userId,
        origin_json: JSON.stringify(body.origin),
        destination_json: JSON.stringify(body.destination),
        mode_json: JSON.stringify(body.mode),
        distance_km: Number(body.distanceKm) || 1,
        started_via: body.startedVia === 'gate' ? 'gate' : 'app',
        started_at: now,
        progress_fraction: 0.05,
        last_lat: typeof origin.lat === 'number' ? origin.lat : null,
        last_lng: typeof origin.lng === 'number' ? origin.lng : null
      };
      const existing = await store.get('active_trips', userId);
      if (existing) {
        await store.update('active_trips', userId, payload);
      } else {
        await store.create('active_trips', userId, payload);
      }
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 201, mintedToken);
    }

    if (pathname === '/api/active-trip' && method === 'PATCH') {
      const body = parseJsonBody(req.bodyText);
      if (!body) return fail('Invalid JSON payload.', 400, mintedToken);
      const existing = await store.get('active_trips', userId);
      if (existing && typeof body.progressFraction === 'number') {
        await store.update('active_trips', userId, {
          progress_fraction: Math.min(1, Math.max(0, body.progressFraction)),
          last_lat: typeof body.lat === 'number' ? body.lat : existing.last_lat,
          last_lng: typeof body.lng === 'number' ? body.lng : existing.last_lng
        });
      }
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    if (pathname === '/api/active-trip' && method === 'DELETE') {
      await store.delete('active_trips', userId);
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    // Complete Trip & Award Weekly Challenge Bonuses
    if (pathname === '/api/trips' && method === 'POST') {
      const body = parseJsonBody(req.bodyText);
      if (!body) return fail('Invalid JSON payload.', 400, mintedToken);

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
        return fail('Missing or invalid trip fields.', 400, mintedToken);
      }

      const now = new Date().toISOString();
      const weekWindow = getCurrentWeekWindow();

      const tripDoc = await store.create('trips', null, {
        user_id: userId,
        origin_id: originId,
        origin_name: originName,
        destination_id: destinationId,
        destination_name: destinationName,
        mode,
        distance_km: distanceKm,
        duration_min: durationMin,
        cost_eur: costEur,
        co2_kg: co2Kg,
        co2_saved_kg: co2SavedKg,
        points_earned: pointsEarned,
        feedback: null,
        started_via: startedVia,
        created_at: now
      });

      const user = await store.get('users', userId);
      let runningBalance = Number(user?.wallet_points || 0) + pointsEarned;
      await store.update('users', userId, { wallet_points: runningBalance, updated_at: now });
      await store.delete('active_trips', userId);

      if (pointsEarned > 0) {
        await store.create('points_ledger', null, {
          user_id: userId,
          delta: pointsEarned,
          balance_after: runningBalance,
          kind: 'trip_earned',
          description: `${originName} → ${destinationName}`,
          trip_id: tripDoc.$id,
          created_at: now
        });
      }

      const completedChallenges: Array<{ id: string; title: string; bonusPoints: number }> = [];
      if (mode !== 'car') {
        const [defs, userChRows] = await Promise.all([
          ensureChallengesSeeded(store),
          store.list('user_challenges', {
            filters: [
              { field: 'user_id', op: 'eq', value: userId },
              { field: 'week_key', op: 'eq', value: weekWindow.weekKey },
              { field: 'joined', op: 'eq', value: true }
            ],
            limit: 25
          })
        ]);

        const defMap = new Map(defs.map((d) => [d.$id, d]));
        for (const uc of userChRows) {
          const def = defMap.get(String(uc.challenge_id));
          if (!def) continue;
          const modeFilter = String(def.mode_filter);
          const matches =
            modeFilter === 'green' ||
            (modeFilter === 'bike' && mode === 'bike') ||
            (modeFilter === 'transit' && (mode === 'rail' || mode === 'metro'));
          if (!matches) continue;

          const nextTrips = Number(uc.user_trips || 0) + 1;
          const targetTrips = Number(def.target_trips || 3);
          const bonusPoints = Number(def.bonus_points || 50);
          const justCompleted = nextTrips >= targetTrips && !Boolean(uc.bonus_awarded);

          if (justCompleted) {
            await store.update('user_challenges', uc.$id, {
              user_trips: nextTrips,
              completed_at: now,
              bonus_awarded: true
            });
            runningBalance += bonusPoints;
            await store.update('users', userId, { wallet_points: runningBalance, updated_at: now });
            await store.create('points_ledger', null, {
              user_id: userId,
              delta: bonusPoints,
              balance_after: runningBalance,
              kind: 'challenge_bonus',
              description: `Challenge completed: ${String(def.title)}`,
              trip_id: tripDoc.$id,
              created_at: now
            });
            completedChallenges.push({ id: def.$id, title: String(def.title), bonusPoints });
          } else {
            await store.update('user_challenges', uc.$id, { user_trips: nextTrips });
          }
        }
      }

      return json(
        { tripId: tripDoc.$id, completedChallenges, state: await getUserState(store, userId, cartoApiKey) },
        201,
        mintedToken
      );
    }

    const feedbackMatch = pathname.match(/^\/api\/trips\/([a-zA-Z0-9._-]+)\/feedback$/);
    if (feedbackMatch && method === 'POST') {
      const tripId = feedbackMatch[1];
      const body = parseJsonBody(req.bodyText);
      const feedback = body?.feedback === 'positive' || body?.feedback === 'negative' ? body.feedback : null;
      if (!feedback) return fail('Feedback must be positive or negative.', 400, mintedToken);
      const existing = await store.get('trips', tripId);
      if (existing && existing.user_id === userId) {
        await store.update('trips', tripId, { feedback });
      }
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    // Rewards & Vouchers
    if (pathname === '/api/rewards/redeem' && method === 'POST') {
      const body = parseJsonBody(req.bodyText) || {};
      const rewardId =
        typeof body.rewardId === 'string' && body.rewardId.trim() ? body.rewardId.trim() : 'rail-credit-5';
      const reward = getRewardById(rewardId);
      if (!reward) return fail('Reward offer not found.', 404, mintedToken);

      const user = await store.get('users', userId);
      const balance = Number(user?.wallet_points || 0);
      if (balance < reward.pointsCost) {
        return fail('Not enough points to redeem this reward.', 409, mintedToken);
      }

      const now = new Date().toISOString();
      const newBalance = balance - reward.pointsCost;
      const voucherCode = `VRD-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Date.now()
        .toString()
        .slice(-4)}`;

      await store.update('users', userId, { wallet_points: newBalance, updated_at: now });
      await store.create('points_ledger', null, {
        user_id: userId,
        delta: -reward.pointsCost,
        balance_after: newBalance,
        kind: 'reward_redeemed',
        description: reward.title,
        trip_id: null,
        created_at: now
      });

      const redDoc = await store.create('redemptions', null, {
        user_id: userId,
        reward_id: reward.id,
        reward_title: reward.title,
        points_spent: reward.pointsCost,
        voucher_code: voucherCode,
        status: 'active',
        redeemed_at: now,
        used_at: null
      });

      return json(
        {
          redemption: {
            id: redDoc.$id,
            rewardId: reward.id,
            rewardTitle: reward.title,
            pointsSpent: reward.pointsCost,
            voucherCode,
            status: 'active',
            redeemedAt: now
          },
          state: await getUserState(store, userId, cartoApiKey)
        },
        201,
        mintedToken
      );
    }

    const voucherUseMatch = pathname.match(/^\/api\/rewards\/vouchers\/([a-zA-Z0-9._-]+)\/use$/);
    if (voucherUseMatch && method === 'POST') {
      const voucherId = voucherUseMatch[1];
      const existing = await store.get('redemptions', voucherId);
      if (!existing || existing.user_id !== userId) {
        return fail('Voucher not found.', 404, mintedToken);
      }
      await store.update('redemptions', voucherId, {
        status: 'used',
        used_at: new Date().toISOString()
      });
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    // Challenges toggle
    const challengeMatch = pathname.match(/^\/api\/challenges\/([a-z0-9-]+)\/toggle$/);
    if (challengeMatch && method === 'POST') {
      const challengeId = challengeMatch[1];
      const body = parseJsonBody(req.bodyText) || {};
      const defs = await ensureChallengesSeeded(store);
      if (!defs.some((d) => d.$id === challengeId)) {
        return fail('Challenge not found.', 404, mintedToken);
      }

      const { weekKey } = getCurrentWeekWindow();
      const rows = await store.list('user_challenges', {
        filters: [
          { field: 'user_id', op: 'eq', value: userId },
          { field: 'challenge_id', op: 'eq', value: challengeId },
          { field: 'week_key', op: 'eq', value: weekKey }
        ],
        limit: 1
      });
      const existing = rows[0];
      const nextJoined = typeof body.joined === 'boolean' ? body.joined : !Boolean(existing?.joined);

      if (existing) {
        await store.update('user_challenges', existing.$id, { joined: nextJoined });
      } else {
        await store.create('user_challenges', null, {
          user_id: userId,
          challenge_id: challengeId,
          week_key: weekKey,
          joined: nextJoined,
          user_trips: 0,
          completed_at: null,
          bonus_awarded: false
        });
      }

      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    // Handle availability check
    if (pathname === '/api/handles/check' && method === 'GET') {
      const normalized = normalizeHandle(req.query.handle || '');
      const check = validateHandle(normalized);
      if (!check.valid) {
        return json({ normalized, valid: false, available: false, reason: check.reason }, 200, mintedToken);
      }
      const matches = await store.list('users', {
        filters: [{ field: 'handle', op: 'eq', value: normalized }],
        limit: 1
      });
      const available = matches.length === 0 || matches[0].$id === userId;
      return json(
        {
          normalized,
          handle: `@${normalized}`,
          valid: true,
          available,
          ...(available ? {} : { reason: 'That handle is already taken.' })
        },
        200,
        mintedToken
      );
    }

    // User lookup by @handle
    if (pathname === '/api/users/lookup' && method === 'GET') {
      const normalized = normalizeHandle(req.query.handle || '');
      const check = validateHandle(normalized);
      if (!check.valid) return json({ found: false, reason: check.reason }, 200, mintedToken);

      const matches = await store.list('users', {
        filters: [{ field: 'handle', op: 'eq', value: normalized }],
        limit: 1
      });
      const target = matches[0];
      if (!target) return json({ found: false }, 200, mintedToken);

      const weekWindow = getCurrentWeekWindow();
      const targetTrips = await store.list('trips', {
        filters: [
          { field: 'user_id', op: 'eq', value: target.$id },
          { field: 'created_at', op: 'gte', value: weekWindow.startIso },
          { field: 'created_at', op: 'lte', value: weekWindow.endIso }
        ],
        limit: 200
      });
      const weeklyPoints = targetTrips.reduce((s, t) => s + Number(t.points_earned || 0), 0);

      if (target.$id === userId) {
        return json(
          {
            found: true,
            relationship: 'self',
            friendshipId: null,
            user: { id: target.$id, name: target.name, handle: `@${target.handle}`, weeklyPoints }
          },
          200,
          mintedToken
        );
      }

      const pairKey = buildFriendshipPairKey(userId, target.$id);
      const existingPairs = await store.list('friendships', {
        filters: [{ field: 'pair_key', op: 'eq', value: pairKey }],
        limit: 1
      });
      const existing = existingPairs[0] || null;
      if (target.is_discoverable === false && !existing) {
        return json({ found: false }, 200, mintedToken);
      }

      let relationship: 'none' | 'friends' | 'outgoing_pending' | 'incoming_pending' = 'none';
      if (existing) {
        relationship =
          existing.status === 'accepted'
            ? 'friends'
            : existing.requester_id === userId
              ? 'outgoing_pending'
              : 'incoming_pending';
      }

      return json(
        {
          found: true,
          relationship,
          friendshipId: existing ? existing.$id : null,
          user: { id: target.$id, name: target.name, handle: `@${target.handle}`, weeklyPoints }
        },
        200,
        mintedToken
      );
    }

    // Mutual friend requests
    if ((pathname === '/api/friends/request' || pathname === '/api/friends') && method === 'POST') {
      const body = parseJsonBody(req.bodyText);
      if (!body) return fail('Invalid JSON payload.', 400, mintedToken);
      const normalized = normalizeHandle(typeof body.handle === 'string' ? body.handle : '');
      const check = validateHandle(normalized);
      if (!check.valid) return fail(check.reason || 'Please enter a valid @handle.', 400, mintedToken);

      const matches = await store.list('users', {
        filters: [{ field: 'handle', op: 'eq', value: normalized }],
        limit: 1
      });
      const target = matches[0];
      if (!target) return fail(`No Verdant user found with handle @${normalized}.`, 404, mintedToken);
      if (target.$id === userId) return fail('You cannot send a friend request to yourself.', 400, mintedToken);

      const pairKey = buildFriendshipPairKey(userId, target.$id);
      const existingPairs = await store.list('friendships', {
        filters: [{ field: 'pair_key', op: 'eq', value: pairKey }],
        limit: 1
      });
      const existing = existingPairs[0] || null;

      if (target.is_discoverable === false && !existing) {
        return fail(`No Verdant user found with handle @${normalized}.`, 404, mintedToken);
      }

      const now = new Date().toISOString();
      if (existing) {
        if (existing.status === 'accepted') {
          return fail(`@${target.handle} is already in your circle.`, 409, mintedToken);
        }
        if (existing.requester_id === userId) {
          return fail(`Friend request to @${target.handle} is already pending.`, 409, mintedToken);
        }
        await store.update('friendships', existing.$id, { status: 'accepted', responded_at: now });
        return json(
          { status: 'accepted', friendshipId: existing.$id, state: await getUserState(store, userId, cartoApiKey) },
          200,
          mintedToken
        );
      }

      const created = await store.create('friendships', null, {
        requester_id: userId,
        addressee_id: target.$id,
        pair_key: pairKey,
        status: 'pending',
        created_at: now,
        responded_at: null
      });
      return json(
        { status: 'pending', requestId: created.$id, state: await getUserState(store, userId, cartoApiKey) },
        201,
        mintedToken
      );
    }

    const acceptMatch = pathname.match(/^\/api\/friends\/requests\/([a-zA-Z0-9._-]+)\/accept$/);
    if (acceptMatch && method === 'POST') {
      const requestId = acceptMatch[1];
      const existing = await store.get('friendships', requestId);
      if (!existing || existing.addressee_id !== userId || existing.status !== 'pending') {
        return fail('Friend request not found.', 404, mintedToken);
      }
      await store.update('friendships', requestId, {
        status: 'accepted',
        responded_at: new Date().toISOString()
      });
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    const declineMatch = pathname.match(/^\/api\/friends\/requests\/([a-zA-Z0-9._-]+)\/decline$/);
    if (declineMatch && method === 'POST') {
      const requestId = declineMatch[1];
      const existing = await store.get('friendships', requestId);
      if (existing && (existing.requester_id === userId || existing.addressee_id === userId)) {
        await store.delete('friendships', requestId);
      }
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    const friendDeleteMatch = pathname.match(/^\/api\/friends\/([a-zA-Z0-9._-]+)$/);
    if (friendDeleteMatch && method === 'DELETE') {
      const friendshipId = friendDeleteMatch[1];
      const existing = await store.get('friendships', friendshipId);
      if (existing && (existing.requester_id === userId || existing.addressee_id === userId)) {
        await store.delete('friendships', friendshipId);
      }
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    // Profile Update
    if (pathname === '/api/profile' && method === 'PATCH') {
      const body = parseJsonBody(req.bodyText);
      if (!body) return fail('Invalid JSON payload.', 400, mintedToken);
      const existing = await store.get('users', userId);
      if (!existing) return fail('User not found.', 404, mintedToken);

      const nextName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 32)
          : String(existing.name);

      let nextHandle = String(existing.handle);
      if (typeof body.handle === 'string' && body.handle.trim()) {
        const normalized = normalizeHandle(body.handle);
        const check = validateHandle(normalized);
        if (!check.valid) return fail(check.reason || 'Invalid handle.', 400, mintedToken);
        const conflict = await store.list('users', {
          filters: [{ field: 'handle', op: 'eq', value: normalized }],
          limit: 1
        });
        if (conflict.length > 0 && conflict[0].$id !== userId) {
          return fail(`@${normalized} is already taken. Try another handle.`, 409, mintedToken);
        }
        nextHandle = normalized;
      }

      const nextDiscoverable =
        typeof body.isDiscoverable === 'boolean'
          ? body.isDiscoverable
          : existing.is_discoverable !== false;
      const nextOnboarding =
        typeof body.onboardingCompleted === 'boolean'
          ? body.onboardingCompleted
          : Boolean(existing.onboarding_completed);

      await store.update('users', userId, {
        name: nextName,
        handle: nextHandle,
        is_discoverable: nextDiscoverable,
        onboarding_completed: nextOnboarding,
        updated_at: new Date().toISOString()
      });
      return json({ state: await getUserState(store, userId, cartoApiKey) }, 200, mintedToken);
    }

    return fail('Not Found', 404, mintedToken);
  };
}
