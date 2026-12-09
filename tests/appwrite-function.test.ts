import { describe, expect, it } from 'bun:test';
import { createMemoryDocStore } from '../functions/verdant-api/src/dbAdapter.ts';
import { createAppwriteHandler } from '../functions/verdant-api/src/handler.ts';

/**
 * Simulates a cross-origin Appwrite Sites browser talking to the Appwrite Function
 * using X-Verdant-Device-Token headers (zero dependency on third-party cookies).
 */
function createAppwriteClient(
  handler: ReturnType<typeof createAppwriteHandler>,
  siteOrigin = 'https://verdant.appwrite.network'
) {
  let deviceToken: string | null = null;

  return {
    getToken: () => deviceToken,
    async call(method: string, pathAndQuery: string, body?: unknown) {
      const [path, qs = ''] = pathAndQuery.split('?');
      const query: Record<string, string> = {};
      for (const [k, v] of new URLSearchParams(qs).entries()) {
        query[k] = v;
      }
      const headers: Record<string, string> = {
        origin: siteOrigin,
        'user-agent': 'iPhone Safari'
      };
      if (deviceToken) {
        headers['x-verdant-device-token'] = deviceToken;
      }

      const out = await handler({
        method,
        path,
        query,
        headers,
        bodyText: body !== undefined ? JSON.stringify(body) : '',
        originUrl: 'https://verdant-api.appwrite.network'
      });

      const minted = out.headers['X-Verdant-Device-Token'];
      if (minted) deviceToken = minted;
      return out;
    }
  };
}

describe('Appwrite Bun Function (verdant-api) End-to-End', () => {
  it('handles CORS preflight, X-Verdant-Device-Token auth, handles, mutual friends, and live scores', async () => {
    const store = createMemoryDocStore();
    const handler = createAppwriteHandler(store, {
      cartoApiKey: 'cb1_appwrite_test',
      siteUrl: 'https://verdant.appwrite.network',
      allowedOrigin: 'https://verdant.appwrite.network'
    });

    const alice = createAppwriteClient(handler);
    const bruno = createAppwriteClient(handler);

    // CORS preflight
    const preflight = await alice.call('OPTIONS', '/api/state');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['Access-Control-Allow-Origin']).toBe('https://verdant.appwrite.network');
    expect(preflight.headers['Access-Control-Expose-Headers']).toContain('X-Verdant-Device-Token');

    // First call mints token & anonymous account with 50 pts and auto guest handle
    const initA = await alice.call('GET', '/api/state');
    expect(initA.status).toBe(200);
    expect(alice.getToken()).toBeTruthy();
    const stateA = initA.body as any;
    expect(stateA.profile.walletPoints).toBe(50);
    expect(stateA.profile.handle).toMatch(/^@guest_/);
    expect(stateA.config.cartoApiKey).toBe('cb1_appwrite_test');

    // Claim handles on both devices
    await alice.call('PATCH', '/api/profile', { name: 'Alice', handle: 'alice_aw', onboardingCompleted: true });
    await bruno.call('PATCH', '/api/profile', { name: 'Bruno', handle: 'bruno_aw', onboardingCompleted: true });

    // Duplicate handle rejected
    const dup = await bruno.call('PATCH', '/api/profile', { handle: 'alice_aw' });
    expect(dup.status).toBe(409);

    // Mutual friend request flow
    const reqRes = await alice.call('POST', '/api/friends/request', { handle: '@bruno_aw' });
    expect(reqRes.status).toBe(201);
    const requestId = (reqRes.body as any).requestId;
    expect(typeof requestId).toBe('string');

    const acceptRes = await bruno.call('POST', `/api/friends/requests/${requestId}/accept`);
    expect(acceptRes.status).toBe(200);
    expect((acceptRes.body as any).state.friends).toHaveLength(1);

    // Bruno joins car-free-streak and logs 3 green trips -> earns +50 challenge bonus
    await bruno.call('POST', '/api/challenges/car-free-streak/toggle', { joined: true });
    const tripPayload = {
      originId: 'alameda',
      originName: 'Alameda',
      destinationId: 'belem',
      destinationName: 'Belém',
      mode: 'bike',
      distanceKm: 8,
      durationMin: 35,
      costEur: 0,
      co2Kg: 0,
      co2SavedKg: 1.6,
      pointsEarned: 100,
      startedVia: 'app'
    };
    await bruno.call('POST', '/api/trips', tripPayload);
    await bruno.call('POST', '/api/trips', tripPayload);
    const thirdTrip = await bruno.call('POST', '/api/trips', tripPayload);
    expect((thirdTrip.body as any).completedChallenges).toEqual([
      { id: 'car-free-streak', title: 'Car-free streak', bonusPoints: 50 }
    ]);
    // 50 welcome + 300 trips + 50 bonus = 400
    expect((thirdTrip.body as any).state.profile.walletPoints).toBe(400);

    // Alice immediately sees Bruno's 300 weekly trip points in her circle
    const aliceNow = await alice.call('GET', '/api/state');
    expect((aliceNow.body as any).friends[0].points).toBe(300);
  });

  it('supports cross-origin magicToken verification, account merge, guest discard, and transit routing', async () => {
    const store = createMemoryDocStore();
    const handler = createAppwriteHandler(store, {
      siteUrl: 'https://verdant.appwrite.network'
    });

    const devA = createAppwriteClient(handler);
    const devB = createAppwriteClient(handler);

    // Dev A logs 90 pts and links email via magic link targeting the Appwrite Site hash (#profile?magicToken=...)
    await devA.call('POST', '/api/trips', {
      originId: 'alameda',
      originName: 'Alameda',
      destinationId: 'rossio',
      destinationName: 'Rossio',
      mode: 'walk',
      distanceKm: 3,
      durationMin: 30,
      costEur: 0,
      co2Kg: 0,
      co2SavedKg: 0.6,
      pointsEarned: 90,
      startedVia: 'app'
    });

    const reqA = await devA.call('POST', '/api/auth/request-link', { email: 'user@example.com' });
    expect((reqA.body as any).magicLinkUrl).toContain('https://verdant.appwrite.network/#profile?magicToken=');
    const magicTokenA = new URL((reqA.body as any).magicLinkUrl).hash.split('magicToken=')[1];

    const verifyA = await devA.call('POST', '/api/auth/verify', { token: decodeURIComponent(magicTokenA) });
    expect(verifyA.status).toBe(200);
    expect((verifyA.body as any).action).toBe('upgraded');
    expect((verifyA.body as any).state.profile.walletPoints).toBe(140);

    // Dev B logs 70 pts as guest, then merges into Dev A via 6-digit code -> 140 + 70 = 210 (no duplicate welcome!)
    await devB.call('POST', '/api/trips', {
      originId: 'alameda',
      originName: 'Alameda',
      destinationId: 'oriente',
      destinationName: 'Oriente',
      mode: 'metro',
      distanceKm: 5,
      durationMin: 14,
      costEur: 1.85,
      co2Kg: 0.2,
      co2SavedKg: 0.9,
      pointsEarned: 70,
      startedVia: 'gate'
    });
    const reqB = await devB.call('POST', '/api/auth/request-link', { email: 'user@example.com' });
    expect((reqB.body as any).existingAccount).toBe(true);
    const verifyB = await devB.call('POST', '/api/auth/verify', {
      email: 'user@example.com',
      code: (reqB.body as any).verificationCode
    });
    expect(verifyB.status).toBe(200);
    expect((verifyB.body as any).action).toBe('merged');
    expect((verifyB.body as any).state.profile.walletPoints).toBe(210);
    expect((verifyB.body as any).state.profile.linkedDevicesCount).toBe(2);

    // Discard / sign out issues a fresh guest token and preserves online user
    const oldTokenB = devB.getToken();
    const signOutB = await devB.call('POST', '/api/auth/discard');
    expect(signOutB.status).toBe(200);
    expect((signOutB.body as any).discardedKind).toBe('signed_out');
    expect(devB.getToken()).not.toBe(oldTokenB);
    expect((signOutB.body as any).state.profile.isGuest).toBe(true);

    // Transit route & reverse-geocode validation inside the Appwrite Function
    const badRev = await devA.call('GET', '/api/reverse-geocode?lat=nan&lng=-9.1');
    expect(badRev.status).toBe(400);

    const transit = await devA.call(
      'GET',
      '/api/transit-route?fromLat=38.7372&fromLng=-9.1338&toLat=38.755426&toLng=-9.265351&fromName=Alameda&toName=Monte%20Abra%C3%A3o'
    );
    expect(transit.status).toBe(200);
    expect((transit.body as any).found).toBe(true);
    expect((transit.body as any).route.kicker).toBe('METRO + CP RAIL');
  });
});
