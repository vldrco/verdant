import { beforeEach, describe, expect, it } from 'bun:test';

// Force an isolated in-memory SQLite database before importing server/db
process.env.VERDANT_DB_PATH = ':memory:';
process.env.CARTO_BASEMAPS_API_KEY = 'cb1_test_key';
delete process.env.RESEND_API_KEY;

const { clearAllDatabaseTables, db } = await import('../db/schema.ts');
const { handleRequest } = await import('../server.ts');

/**
 * Lightweight per-device cookie jar simulating an independent browser/device.
 */
function createDeviceClient(userAgent = 'Chrome/130') {
  let cookiePair: string | null = null;

  return {
    getCookie: () => cookiePair,
    async fetch(path: string, options: RequestInit = {}) {
      const headers = new Headers(options.headers || {});
      headers.set('User-Agent', userAgent);
      if (cookiePair) {
        headers.set('Cookie', cookiePair);
      }

      const req = new Request(`http://localhost${path}`, { ...options, headers });
      const res = await handleRequest(req);

      const setCookie = res.headers.get('set-cookie');
      if (setCookie) {
        const firstPart = setCookie.split(';')[0]?.trim();
        if (firstPart) cookiePair = firstPart;
      }

      const contentType = res.headers.get('content-type') || '';
      const body = contentType.includes('application/json') ? await res.json() : await res.text();
      return {
        status: res.status,
        body,
        headers: res.headers,
        setCookie
      };
    }
  };
}

function sampleTripPayload(overrides: Record<string, unknown> = {}) {
  return {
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
    startedVia: 'app',
    ...overrides
  };
}

describe('Verdant Anonymous Device Auth, Social Circle, Challenges & Persistence API', () => {
  beforeEach(() => {
    clearAllDatabaseTables();
  });

  it('serves PWA entry/manifest and blocks sensitive files', async () => {
    const client = createDeviceClient();
    const home = await client.fetch('/');
    expect(home.status).toBe(200);
    expect(home.body).toContain('manifest.webmanifest');

    const manifest = await client.fetch('/manifest.webmanifest');
    expect(manifest.status).toBe(200);

    expect((await client.fetch('/.env')).status).toBe(404);
    expect((await client.fetch('/db/verdant.sqlite')).status).toBe(404);
    expect((await client.fetch('/server.ts')).status).toBe(404);
    expect((await client.fetch('/tests/api.test.ts')).status).toBe(404);
  });

  it('tags first-time devices with an anonymous session, unique guest handle, zero dummy friends, and zero-based challenges', async () => {
    const deviceA = createDeviceClient('iPhone Safari');
    const deviceB = createDeviceClient('Android Chrome');

    const firstA = await deviceA.fetch('/api/state');
    expect(firstA.status).toBe(200);
    expect(firstA.setCookie).toContain('verdant_device=');
    expect(firstA.setCookie).toContain('HttpOnly');
    expect(firstA.setCookie).toContain('SameSite=Lax');

    expect(firstA.body.profile.isGuest).toBe(true);
    expect(firstA.body.profile.email).toBeNull();
    expect(firstA.body.profile.handle).toMatch(/^@guest_[a-z0-9]{6}$/);
    expect(firstA.body.profile.isDiscoverable).toBe(true);
    expect(firstA.body.profile.walletPoints).toBe(50);
    expect(firstA.body.profile.onboardingCompleted).toBe(false);
    expect(firstA.body.friends).toEqual([]);
    expect(firstA.body.friendRequests).toEqual({ incoming: [], outgoing: [] });

    const featured = firstA.body.challenges.find((c: { isFeatured: boolean }) => c.isFeatured);
    expect(featured.id).toBe('car-free-streak');
    expect(featured.targetTrips).toBe(3);
    expect(featured.bonusPoints).toBe(50);
    expect(featured.participantsCount).toBe(0);
    expect(featured.totalTrips).toBe(0);

    // Repeat visit reuses session without re-minting cookie
    const secondA = await deviceA.fetch('/api/state');
    expect(secondA.setCookie).toBeNull();
    expect(secondA.body.profile.id).toBe(firstA.body.profile.id);

    // Separate Device B gets its own isolated account & distinct handle
    const firstB = await deviceB.fetch('/api/state');
    expect(firstB.body.profile.id).not.toBe(firstA.body.profile.id);
    expect(firstB.body.profile.handle).not.toBe(firstA.body.profile.handle);
  });

  it('validates and enforces unique @handles during onboarding and profile edits', async () => {
    const deviceA = createDeviceClient();
    const deviceB = createDeviceClient();

    // Invalid handle check
    const badCheck = await deviceA.fetch('/api/handles/check?handle=a!');
    expect(badCheck.status).toBe(200);
    expect(badCheck.body.valid).toBe(false);
    expect(badCheck.body.available).toBe(false);

    // Valid handle check
    const goodCheck = await deviceA.fetch('/api/handles/check?handle=@Ines_LX');
    expect(goodCheck.body.valid).toBe(true);
    expect(goodCheck.body.available).toBe(true);
    expect(goodCheck.body.normalized).toBe('ines_lx');

    // Device A claims @ines_lx
    const claimA = await deviceA.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Inês', handle: '@Ines_LX', onboardingCompleted: true })
    });
    expect(claimA.status).toBe(200);
    expect(claimA.body.state.profile.name).toBe('Inês');
    expect(claimA.body.state.profile.handle).toBe('@ines_lx');
    expect(claimA.body.state.profile.onboardingCompleted).toBe(true);

    // Device A sees its own handle as still available for itself
    const ownCheck = await deviceA.fetch('/api/handles/check?handle=ines_lx');
    expect(ownCheck.body.available).toBe(true);

    // Device B sees @ines_lx as taken and gets 409 when trying to claim it
    const takenCheck = await deviceB.fetch('/api/handles/check?handle=ines_lx');
    expect(takenCheck.body.available).toBe(false);

    const dupClaimB = await deviceB.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Other', handle: 'ines_lx' })
    });
    expect(dupClaimB.status).toBe(409);
  });

  it('supports mutual friend requests by @handle with approval, live weekly points, privacy toggle, and removal', async () => {
    const alice = createDeviceClient('iPhone');
    const bruno = createDeviceClient('Android');
    const carla = createDeviceClient('Firefox');

    await alice.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alice', handle: 'alice_lx', onboardingCompleted: true })
    });
    await bruno.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bruno', handle: 'bruno_lx', onboardingCompleted: true })
    });
    await carla.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Carla', handle: 'carla_private', isDiscoverable: false })
    });

    // Privacy check: Carla is hidden from handle lookup and friend requests
    const lookupCarla = await alice.fetch('/api/users/lookup?handle=carla_private');
    expect(lookupCarla.body.found).toBe(false);
    const reqCarla = await alice.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'carla_private' })
    });
    expect(reqCarla.status).toBe(404);

    // Self-request rejected
    const selfReq = await alice.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: '@alice_lx' })
    });
    expect(selfReq.status).toBe(400);

    // Alice looks up Bruno by handle
    const lookupBruno = await alice.fetch('/api/users/lookup?handle=@Bruno_LX');
    expect(lookupBruno.body.found).toBe(true);
    expect(lookupBruno.body.relationship).toBe('none');
    expect(lookupBruno.body.user.name).toBe('Bruno');

    // Alice sends friend request -> pending approval (neither is in friends yet)
    const sendReq = await alice.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'bruno_lx' })
    });
    expect(sendReq.status).toBe(201);
    expect(sendReq.body.status).toBe('pending');
    expect(sendReq.body.state.friends).toHaveLength(0);
    expect(sendReq.body.state.friendRequests.outgoing).toHaveLength(1);
    expect(sendReq.body.state.friendRequests.outgoing[0].handle).toBe('@bruno_lx');

    // Duplicate send fails
    const dupSend = await alice.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'bruno_lx' })
    });
    expect(dupSend.status).toBe(409);

    // Bruno sees Alice's incoming request and accepts it
    const brunoStateBefore = await bruno.fetch('/api/state');
    expect(brunoStateBefore.body.friendRequests.incoming).toHaveLength(1);
    expect(brunoStateBefore.body.friendRequests.incoming[0].handle).toBe('@alice_lx');
    const requestId = brunoStateBefore.body.friendRequests.incoming[0].id;

    const acceptRes = await bruno.fetch(`/api/friends/requests/${requestId}/accept`, {
      method: 'POST'
    });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.state.friendRequests.incoming).toHaveLength(0);
    expect(acceptRes.body.state.friends).toHaveLength(1);
    expect(acceptRes.body.state.friends[0].handle).toBe('@alice_lx');

    // Bruno logs a 160-pt trip -> Alice immediately sees Bruno's live weekly points!
    await bruno.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ pointsEarned: 160 }))
    });

    const aliceStateAfter = await alice.fetch('/api/state');
    expect(aliceStateAfter.body.friends).toHaveLength(1);
    expect(aliceStateAfter.body.friends[0].handle).toBe('@bruno_lx');
    expect(aliceStateAfter.body.friends[0].points).toBe(160);
    expect(aliceStateAfter.body.friends[0].weeklyTripsCount).toBe(1);

    // Removing the friend removes it for both users
    const friendshipId = aliceStateAfter.body.friends[0].id;
    const delRes = await alice.fetch(`/api/friends/${friendshipId}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(delRes.body.state.friends).toHaveLength(0);

    const brunoAfterDel = await bruno.fetch('/api/state');
    expect(brunoAfterDel.body.friends).toHaveLength(0);
  });

  it('auto-accepts inverse friend requests and supports declining pending requests', async () => {
    const devA = createDeviceClient();
    const devB = createDeviceClient();
    await devA.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', handle: 'user_alpha' })
    });
    await devB.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'B', handle: 'user_beta' })
    });

    // A requests B, then B requests A -> auto-accepts immediately
    await devA.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'user_beta' })
    });
    const inverseReq = await devB.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'user_alpha' })
    });
    expect(inverseReq.status).toBe(200);
    expect(inverseReq.body.status).toBe('accepted');
    expect(inverseReq.body.state.friends).toHaveLength(1);

    // Remove and test decline flow
    await devA.fetch(`/api/friends/${inverseReq.body.friendshipId}`, { method: 'DELETE' });
    const req2 = await devA.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'user_beta' })
    });
    const decline = await devB.fetch(`/api/friends/requests/${req2.body.requestId}/decline`, {
      method: 'POST'
    });
    expect(decline.status).toBe(200);
    expect(decline.body.state.friendRequests.incoming).toHaveLength(0);
    expect((await devA.fetch('/api/state')).body.friendRequests.outgoing).toHaveLength(0);
  });

  it('tracks real weekly challenges, friends participating, and one-time bonus point payouts', async () => {
    const userA = createDeviceClient();
    const userB = createDeviceClient();

    await userA.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Marta', handle: 'marta_lx' })
    });
    await userB.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Tiago', handle: 'tiago_lx' })
    });

    // Become mutual friends
    const req = await userA.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'tiago_lx' })
    });
    await userB.fetch(`/api/friends/requests/${req.body.requestId}/accept`, { method: 'POST' });

    // Both join featured "car-free-streak" (target: 3 green trips, bonus: +50 pts)
    await userA.fetch('/api/challenges/car-free-streak/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joined: true })
    });
    await userB.fetch('/api/challenges/car-free-streak/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joined: true })
    });

    // Car trip does NOT count toward car-free-streak
    const carTrip = await userA.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'car', pointsEarned: 0, co2SavedKg: 0 }))
    });
    expect(carTrip.body.completedChallenges).toEqual([]);
    const chAfterCar = carTrip.body.state.challenges.find((c: { id: string }) => c.id === 'car-free-streak');
    expect(chAfterCar.userTrips).toBe(0);
    expect(chAfterCar.participantsCount).toBe(2);
    expect(chAfterCar.friendsJoined).toHaveLength(1);
    expect(chAfterCar.friendsJoined[0].handle).toBe('@tiago_lx');

    // Log 3 green trips -> 3rd trip completes challenge and awards +50 bonus pts ONCE
    await userA.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'walk', pointsEarned: 60 }))
    });
    await userA.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'metro', pointsEarned: 70 }))
    });
    const thirdTrip = await userA.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'bike', pointsEarned: 80 }))
    });

    expect(thirdTrip.body.completedChallenges).toEqual([
      { id: 'car-free-streak', title: 'Car-free streak', bonusPoints: 50 }
    ]);
    // Wallet = 50 starter + 60 + 70 + 80 + 50 bonus = 310
    expect(thirdTrip.body.state.profile.walletPoints).toBe(310);
    const completedCh = thirdTrip.body.state.challenges.find(
      (c: { id: string }) => c.id === 'car-free-streak'
    );
    expect(completedCh.completed).toBe(true);
    expect(completedCh.userTrips).toBe(3);
    expect(completedCh.totalTrips).toBe(3);

    // Leaving & rejoining + taking a 4th trip does NOT double-award bonus
    await userA.fetch('/api/challenges/car-free-streak/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joined: false })
    });
    await userA.fetch('/api/challenges/car-free-streak/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joined: true })
    });
    const fourthTrip = await userA.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'walk', pointsEarned: 40 }))
    });
    expect(fourthTrip.body.completedChallenges).toEqual([]);
    expect(fourthTrip.body.state.profile.walletPoints).toBe(350);
  });

  it('persists active trips across refreshes and clears them upon completion', async () => {
    const device = createDeviceClient();

    const startRes = await device.fetch('/api/active-trip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        origin: { id: 'alameda', name: 'Alameda', lat: 38.7372, lng: -9.1338 },
        destination: { id: 'belem', name: 'Belém', lat: 38.6956, lng: -9.2064 },
        distanceKm: 9.2,
        startedVia: 'app',
        mode: {
          id: 'bike',
          label: 'Bike',
          durationMin: 40,
          costEur: 0,
          co2Kg: 0,
          co2SavedKg: 1.84,
          points: 250,
          polyline: []
        }
      })
    });
    expect(startRes.status).toBe(201);
    expect(startRes.body.state.activeTrip.origin.name).toBe('Alameda');

    const patchRes = await device.fetch('/api/active-trip', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ progressFraction: 0.65, lat: 38.71, lng: -9.17 })
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.state.activeTrip.progressFraction).toBeCloseTo(0.65, 2);

    const completeRes = await device.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ pointsEarned: 250 }))
    });
    expect(completeRes.status).toBe(201);
    expect(completeRes.body.state.activeTrip).toBeNull();
    expect(completeRes.body.state.profile.walletPoints).toBe(300);
    expect(completeRes.body.state.weekly.points).toBe(250);
  });

  it('filters weekly stats separately from older lifetime trips', async () => {
    const device = createDeviceClient();
    const initial = await device.fetch('/api/state');
    const userId = initial.body.profile.id;

    const oldDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    db.query(
      `INSERT INTO trips (
        user_id, origin_id, origin_name, destination_id, destination_name,
        mode, distance_km, duration_min, cost_eur, co2_kg, co2_saved_kg,
        points_earned, feedback, started_via, created_at
      ) VALUES (?, 'alameda', 'Alameda', 'belem', 'Belém', 'bike', 9, 36, 0, 0, 1.8, 220, NULL, 'app', ?)`
    ).run(userId, oldDate);

    const { body } = await device.fetch('/api/state');
    expect(body.weekly.tripsCount).toBe(0);
    expect(body.weekly.points).toBe(0);
    expect(body.lifetime.tripsCount).toBe(1);
    expect(body.lifetime.points).toBe(220);
  });

  it('supports multi-reward catalog redemption and voucher usage', async () => {
    const device = createDeviceClient();

    expect(
      (
        await device.fetch('/api/rewards/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rewardId: 'gira-day-pass' })
        })
      ).status
    ).toBe(409);

    await device.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ pointsEarned: 220 }))
    });

    const redeemRes = await device.fetch('/api/rewards/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rewardId: 'gira-day-pass' })
    });
    expect(redeemRes.status).toBe(201);
    expect(redeemRes.body.state.profile.walletPoints).toBe(20);
    expect(redeemRes.body.redemption.voucherCode).toMatch(/^VRD-/);

    const useRes = await device.fetch(`/api/rewards/vouchers/${redeemRes.body.redemption.id}/use`, {
      method: 'POST'
    });
    expect(useRes.status).toBe(200);
    expect(useRes.body.state.redemptions[0].status).toBe('used');
  });

  it('upgrades via passwordless email, preserves friendships during cross-device merge, and cascades guest discard', async () => {
    const deviceA = createDeviceClient('iPhone Safari');
    const deviceB = createDeviceClient('Firefox Desktop');
    const friendC = createDeviceClient('Chrome Android');

    await friendC.fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Diogo', handle: 'diogo_lx' })
    });

    // Device A upgrades to email account with 100-pt trip (wallet = 150)
    const initA = await deviceA.fetch('/api/state');
    const originalUserIdA = initA.body.profile.id;

    await deviceA.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'walk', pointsEarned: 100 }))
    });

    const reqLinkA = await deviceA.fetch('/api/auth/request-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ines@example.com' })
    });
    const verifyA = await deviceA.fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ines@example.com', code: reqLinkA.body.verificationCode })
    });
    expect(verifyA.body.action).toBe('upgraded');

    // Device B (separate guest) logs 80-pt trip AND becomes friends with Diogo
    await deviceB.fetch('/api/trips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleTripPayload({ mode: 'metro', pointsEarned: 80 }))
    });
    const friendReq = await deviceB.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'diogo_lx' })
    });
    await friendC.fetch(`/api/friends/requests/${friendReq.body.requestId}/accept`, {
      method: 'POST'
    });

    // Device B links same email via magic link -> merges trip & friendship into Device A without duplicating welcome bonus
    const reqLinkB = await deviceB.fetch('/api/auth/request-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ines@example.com' })
    });
    const magicPath =
      new URL(reqLinkB.body.magicLinkUrl).pathname + new URL(reqLinkB.body.magicLinkUrl).search;
    const callbackRes = await deviceB.fetch(magicPath);
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get('location')).toBe('/#profile?verify=merged');

    const syncedA = await deviceA.fetch('/api/state');
    expect(syncedA.body.profile.id).toBe(originalUserIdA);
    expect(syncedA.body.profile.walletPoints).toBe(230);
    expect(syncedA.body.profile.linkedDevicesCount).toBe(2);
    expect(syncedA.body.friends).toHaveLength(1);
    expect(syncedA.body.friends[0].handle).toBe('@diogo_lx');

    // Disposable guest discard cascades friendships out cleanly
    const discardable = createDeviceClient();
    const reqD = await discardable.fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'diogo_lx' })
    });
    await friendC.fetch(`/api/friends/requests/${reqD.body.requestId}/accept`, { method: 'POST' });
    expect((await friendC.fetch('/api/state')).body.friends).toHaveLength(2);

    const discardRes = await discardable.fetch('/api/auth/discard', { method: 'POST' });
    expect(discardRes.body.discardedKind).toBe('guest');
    // Diogo now only has the merged online account left in their circle!
    expect((await friendC.fetch('/api/state')).body.friends).toHaveLength(1);
  });

  it('validates geocode and route-geometry query endpoints safely', async () => {
    const client = createDeviceClient();

    const shortGeo = await client.fetch('/api/geocode?q=a');
    expect(shortGeo.status).toBe(200);
    expect(shortGeo.body.results).toEqual([]);

    const badRev = await client.fetch('/api/reverse-geocode?lat=bad&lng=-9.1');
    expect(badRev.status).toBe(400);

    const badRoute = await client.fetch('/api/route-geometry?fromLat=bad&fromLng=-9.1&toLat=38.7&toLng=-9.1');
    expect(badRoute.status).toBe(400);

    const okRoute = await client.fetch(
      '/api/route-geometry?fromLat=38.7372&fromLng=-9.1338&toLat=38.7075&toLng=-9.1365&mode=walk'
    );
    expect(okRoute.status).toBe(200);
    expect(['osrm', 'fallback']).toContain(okRoute.body.source);

    const transitRoute = await client.fetch(
      '/api/transit-route?fromLat=38.7372&fromLng=-9.1338&toLat=38.755426&toLng=-9.265351&fromName=Alameda&toName=Monte%20Abra%C3%A3o'
    );
    expect(transitRoute.status).toBe(200);
    expect(transitRoute.body.found).toBe(true);
    expect(transitRoute.body.route.kicker).toBe('METRO + CP RAIL');
    expect(transitRoute.body.route.legs.some((l: { shortName?: string }) => l.shortName === 'CP Sintra')).toBe(
      true
    );
  });
});
