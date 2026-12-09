import type { DocRecord, DocStore } from './dbAdapter.ts';

export const WELCOME_STARTER_POINTS = 50;
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 365;
export const VERIFICATION_TTL_MINUTES = 15;

export interface RewardCatalogItem {
  id: string;
  title: string;
  description: string;
  pointsCost: number;
  featured?: boolean;
}

export const REWARD_CATALOG: RewardCatalogItem[] = [
  {
    id: 'rail-credit-5',
    title: '€5 travel credit',
    description: 'Toward a future rail ticket with a participating travel partner.',
    pointsCost: 500,
    featured: true
  },
  {
    id: 'gira-day-pass',
    title: 'GIRA bike day pass',
    description: '24-hour Lisbon shared bike unlock pass for green commutes.',
    pointsCost: 250
  },
  {
    id: 'metro-topup-10',
    title: '€10 Navegante top-up',
    description: 'Credit toward a Lisbon Metro, Carris, or CP monthly pass.',
    pointsCost: 900
  }
];

export const DEFAULT_CHALLENGES = [
  {
    id: 'car-free-streak',
    title: 'Car-free streak',
    subtitle: 'Complete 3 low-carbon trips this week.',
    mode_filter: 'green',
    qualifying_label: 'Walk, bike, metro or rail',
    unit_label: 'green trips',
    target_trips: 3,
    bonus_points: 50,
    is_featured: true,
    sort_order: 1
  },
  {
    id: 'lisbon-cycle-club',
    title: 'Tagus cycle streak',
    subtitle: 'Log 4 bike rides across Lisbon this week.',
    mode_filter: 'bike',
    qualifying_label: 'Bike rides',
    unit_label: 'bike rides',
    target_trips: 4,
    bonus_points: 75,
    is_featured: false,
    sort_order: 2
  },
  {
    id: 'metro-commuters',
    title: 'Metro gate regulars',
    subtitle: 'Track 5 metro or rail trips this week.',
    mode_filter: 'transit',
    qualifying_label: 'Metro & rail trips',
    unit_label: 'transit trips',
    target_trips: 5,
    bonus_points: 100,
    is_featured: false,
    sort_order: 3
  }
];

export function getRewardById(rewardId: string): RewardCatalogItem | undefined {
  return REWARD_CATALOG.find((item) => item.id === rewardId);
}

export function hashSecret(raw: string): string {
  return new Bun.CryptoHasher('sha256').update(raw).digest('hex');
}

export function generateRandomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

export function generateSixDigitCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(bytes[0] % 1_000_000).padStart(6, '0');
}

export function normalizeHandle(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

export function validateHandle(normalized: string): { valid: boolean; reason?: string } {
  if (!normalized) {
    return { valid: false, reason: 'Please choose a handle.' };
  }
  if (normalized.length < 3 || normalized.length > 20) {
    return { valid: false, reason: 'Handle must be 3–20 characters.' };
  }
  if (!/^[a-z0-9_]+$/.test(normalized)) {
    return { valid: false, reason: 'Use only letters, numbers, and underscores.' };
  }
  return { valid: true };
}

export function buildFriendshipPairKey(userA: string, userB: string): string {
  return userA < userB ? `${userA}:${userB}` : `${userB}:${userA}`;
}

export function getCurrentWeekWindow(referenceDate = new Date()) {
  const start = new Date(referenceDate);
  const day = start.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  start.setDate(start.getDate() + diffToMonday);
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  end.setHours(23, 59, 59, 999);

  const pad = (n: number) => String(n).padStart(2, '0');
  const weekKey = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;

  const fmt = (d: Date) =>
    d
      .toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
      .toUpperCase();

  return {
    weekKey,
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    dateRange: `${fmt(start)} – ${fmt(end)}`
  };
}

export async function ensureChallengesSeeded(store: DocStore): Promise<DocRecord[]> {
  const existing = await store.list('challenges', { orderAsc: 'sort_order', limit: 25 });
  if (existing.length >= DEFAULT_CHALLENGES.length) {
    return existing;
  }

  const existingIds = new Set(existing.map((c) => c.$id));
  for (const ch of DEFAULT_CHALLENGES) {
    if (!existingIds.has(ch.id)) {
      const { id, ...rest } = ch;
      try {
        await store.create('challenges', id, rest);
      } catch {
        // Ignore concurrent seed race
      }
    }
  }
  return store.list('challenges', { orderAsc: 'sort_order', limit: 25 });
}

async function generateUniqueGuestHandle(store: DocStore, seedId: string): Promise<string> {
  const base = `guest_${seedId.replaceAll('-', '').slice(0, 6).toLowerCase()}`;
  const found = await store.list('users', { filters: [{ field: 'handle', op: 'eq', value: base }], limit: 1 });
  if (found.length === 0) return base;

  for (let i = 0; i < 8; i += 1) {
    const candidate = `guest_${generateSixDigitCode()}`;
    const check = await store.list('users', {
      filters: [{ field: 'handle', op: 'eq', value: candidate }],
      limit: 1
    });
    if (check.length === 0) return candidate;
  }
  return `guest_${Date.now().toString(36).slice(-8)}`;
}

export async function createAnonymousAccount(
  store: DocStore,
  deviceLabel = 'Web browser'
): Promise<{ userId: string; handle: string; rawToken: string; sessionId: string; tokenHash: string }> {
  const userId = crypto.randomUUID();
  const handle = await generateUniqueGuestHandle(store, userId);
  const rawToken = generateRandomToken(32);
  const tokenHash = hashSecret(rawToken);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await store.create('users', userId, {
    name: 'Guest',
    handle,
    is_discoverable: true,
    is_anonymous: true,
    email: null,
    wallet_points: WELCOME_STARTER_POINTS,
    goal_target_points: 500,
    onboarding_completed: false,
    created_at: nowIso,
    updated_at: nowIso
  });

  const session = await store.create('sessions', null, {
    token_hash: tokenHash,
    user_id: userId,
    device_label: deviceLabel,
    created_at: nowIso,
    last_seen_at: nowIso,
    expires_at: expiresIso
  });

  await store.create('points_ledger', null, {
    user_id: userId,
    delta: WELCOME_STARTER_POINTS,
    balance_after: WELCOME_STARTER_POINTS,
    kind: 'welcome_bonus',
    description: 'Welcome starter bonus',
    trip_id: null,
    created_at: nowIso
  });

  return { userId, handle, rawToken, sessionId: session.$id, tokenHash };
}

export async function resolveSessionByRawToken(
  store: DocStore,
  rawToken: string
): Promise<{ user: DocRecord; session: DocRecord } | null> {
  const tokenHash = hashSecret(rawToken);
  const sessions = await store.list('sessions', {
    filters: [{ field: 'token_hash', op: 'eq', value: tokenHash }],
    limit: 1
  });
  const session = sessions[0];
  if (!session) return null;

  if (new Date(String(session.expires_at)).getTime() <= Date.now()) {
    await store.delete('sessions', session.$id);
    return null;
  }

  const user = await store.get('users', String(session.user_id));
  if (!user) return null;

  await store.update('sessions', session.$id, { last_seen_at: new Date().toISOString() });
  return { user, session };
}

export async function deleteUserCascade(store: DocStore, userId: string): Promise<void> {
  const [sessions, verifications, trips, ledger, redemptions, userChallenges, reqFriends, addFriends] =
    await Promise.all([
      store.list('sessions', { filters: [{ field: 'user_id', op: 'eq', value: userId }], limit: 100 }),
      store.list('email_verifications', { filters: [{ field: 'user_id', op: 'eq', value: userId }], limit: 100 }),
      store.list('trips', { filters: [{ field: 'user_id', op: 'eq', value: userId }], limit: 500 }),
      store.list('points_ledger', { filters: [{ field: 'user_id', op: 'eq', value: userId }], limit: 500 }),
      store.list('redemptions', { filters: [{ field: 'user_id', op: 'eq', value: userId }], limit: 100 }),
      store.list('user_challenges', { filters: [{ field: 'user_id', op: 'eq', value: userId }], limit: 100 }),
      store.list('friendships', { filters: [{ field: 'requester_id', op: 'eq', value: userId }], limit: 100 }),
      store.list('friendships', { filters: [{ field: 'addressee_id', op: 'eq', value: userId }], limit: 100 })
    ]);

  await Promise.all([
    store.delete('active_trips', userId),
    ...sessions.map((r) => store.delete('sessions', r.$id)),
    ...verifications.map((r) => store.delete('email_verifications', r.$id)),
    ...trips.map((r) => store.delete('trips', r.$id)),
    ...ledger.map((r) => store.delete('points_ledger', r.$id)),
    ...redemptions.map((r) => store.delete('redemptions', r.$id)),
    ...userChallenges.map((r) => store.delete('user_challenges', r.$id)),
    ...reqFriends.map((r) => store.delete('friendships', r.$id)),
    ...addFriends.map((r) => store.delete('friendships', r.$id))
  ]);

  await store.delete('users', userId);
}

export async function mergeAnonymousUserIntoAccount(
  store: DocStore,
  sourceAnonUserId: string,
  targetUserId: string,
  currentSessionId: string
): Promise<{ mergedTripsCount: number; mergedPoints: number }> {
  if (sourceAnonUserId === targetUserId) {
    return { mergedTripsCount: 0, mergedPoints: 0 };
  }

  const nowIso = new Date().toISOString();

  const [sourceTrips, sourceRedemptions, sourceActive, targetActive, sourceLedger, sourceChallenges, reqF, addF] =
    await Promise.all([
      store.list('trips', { filters: [{ field: 'user_id', op: 'eq', value: sourceAnonUserId }], limit: 500 }),
      store.list('redemptions', { filters: [{ field: 'user_id', op: 'eq', value: sourceAnonUserId }], limit: 100 }),
      store.get('active_trips', sourceAnonUserId),
      store.get('active_trips', targetUserId),
      store.list('points_ledger', { filters: [{ field: 'user_id', op: 'eq', value: sourceAnonUserId }], limit: 500 }),
      store.list('user_challenges', { filters: [{ field: 'user_id', op: 'eq', value: sourceAnonUserId }], limit: 100 }),
      store.list('friendships', { filters: [{ field: 'requester_id', op: 'eq', value: sourceAnonUserId }], limit: 100 }),
      store.list('friendships', { filters: [{ field: 'addressee_id', op: 'eq', value: sourceAnonUserId }], limit: 100 })
    ]);

  let mergedPoints = 0;
  for (const t of sourceTrips) {
    mergedPoints += Number(t.points_earned || 0);
    await store.update('trips', t.$id, { user_id: targetUserId });
  }

  for (const r of sourceRedemptions) {
    await store.update('redemptions', r.$id, { user_id: targetUserId });
  }

  if (sourceActive && !targetActive) {
    const { $id: _oldId, ...rest } = sourceActive;
    await store.create('active_trips', targetUserId, { ...rest, user_id: targetUserId });
    await store.delete('active_trips', sourceAnonUserId);
  }

  // Sum non-welcome ledger entries (so welcome bonus is never duplicated)
  let netNonWelcome = 0;
  for (const entry of sourceLedger) {
    if (entry.kind !== 'welcome_bonus') {
      netNonWelcome += Number(entry.delta || 0);
    }
  }

  if (netNonWelcome !== 0) {
    const targetUser = await store.get('users', targetUserId);
    if (targetUser) {
      const updatedWallet = Math.max(0, Number(targetUser.wallet_points || 0) + netNonWelcome);
      await store.update('users', targetUserId, { wallet_points: updatedWallet, updated_at: nowIso });
      await store.create('points_ledger', null, {
        user_id: targetUserId,
        delta: netNonWelcome,
        balance_after: updatedWallet,
        kind: 'account_merge',
        description: 'Merged progress from guest device',
        trip_id: null,
        created_at: nowIso
      });
    }
  }

  // Merge weekly challenges
  for (const ch of sourceChallenges) {
    const existingTargetCh = await store.list('user_challenges', {
      filters: [
        { field: 'user_id', op: 'eq', value: targetUserId },
        { field: 'challenge_id', op: 'eq', value: ch.challenge_id },
        { field: 'week_key', op: 'eq', value: ch.week_key }
      ],
      limit: 1
    });

    if (existingTargetCh.length > 0) {
      const targetRow = existingTargetCh[0];
      await store.update('user_challenges', targetRow.$id, {
        joined: Boolean(targetRow.joined) || Boolean(ch.joined),
        user_trips: Number(targetRow.user_trips || 0) + Number(ch.user_trips || 0),
        completed_at: targetRow.completed_at || ch.completed_at || null,
        bonus_awarded: Boolean(targetRow.bonus_awarded) || Boolean(ch.bonus_awarded)
      });
    } else {
      await store.create('user_challenges', null, {
        user_id: targetUserId,
        challenge_id: ch.challenge_id,
        week_key: ch.week_key,
        joined: Boolean(ch.joined),
        user_trips: Number(ch.user_trips || 0),
        completed_at: ch.completed_at || null,
        bonus_awarded: Boolean(ch.bonus_awarded)
      });
    }
  }

  // Merge friendships without duplicates or self-links
  const allSourceFriendships = [...reqF, ...addF];
  for (const fr of allSourceFriendships) {
    const otherId = fr.requester_id === sourceAnonUserId ? String(fr.addressee_id) : String(fr.requester_id);
    if (otherId === targetUserId) continue;

    const newPairKey = buildFriendshipPairKey(targetUserId, otherId);
    const existingPair = await store.list('friendships', {
      filters: [{ field: 'pair_key', op: 'eq', value: newPairKey }],
      limit: 1
    });

    if (existingPair.length > 0) {
      if (existingPair[0].status === 'pending' && fr.status === 'accepted') {
        await store.update('friendships', existingPair[0].$id, {
          status: 'accepted',
          responded_at: fr.responded_at || nowIso
        });
      }
    } else {
      const nextRequester = fr.requester_id === sourceAnonUserId ? targetUserId : String(fr.requester_id);
      const nextAddressee = fr.addressee_id === sourceAnonUserId ? targetUserId : String(fr.addressee_id);
      await store.update('friendships', fr.$id, {
        requester_id: nextRequester,
        addressee_id: nextAddressee,
        pair_key: newPairKey
      });
    }
  }

  // Re-point current device session to the target online account BEFORE deleting anonymous user
  await store.update('sessions', currentSessionId, {
    user_id: targetUserId,
    last_seen_at: nowIso
  });

  await deleteUserCascade(store, sourceAnonUserId);
  return { mergedTripsCount: sourceTrips.length, mergedPoints };
}

async function computeWeeklyStatsForUser(
  store: DocStore,
  userId: string,
  startIso: string,
  endIso: string
): Promise<{ points: number; tripsCount: number }> {
  const trips = await store.list('trips', {
    filters: [
      { field: 'user_id', op: 'eq', value: userId },
      { field: 'created_at', op: 'gte', value: startIso },
      { field: 'created_at', op: 'lte', value: endIso }
    ],
    limit: 200
  });
  let points = 0;
  for (const t of trips) {
    points += Number(t.points_earned || 0);
  }
  return { points, tripsCount: trips.length };
}

export async function getUserState(store: DocStore, userId: string, cartoApiKey = '') {
  const userRow = await store.get('users', userId);
  if (!userRow) throw new Error('User not found');

  const weekWindow = getCurrentWeekWindow();

  const [
    allUserTrips,
    ledgerRows,
    redemptionRows,
    challengeDefs,
    weekUserChallenges,
    activeTripRow,
    userSessions,
    reqFriendships,
    addFriendships
  ] = await Promise.all([
    store.list('trips', {
      filters: [{ field: 'user_id', op: 'eq', value: userId }],
      orderDesc: 'created_at',
      limit: 200
    }),
    store.list('points_ledger', {
      filters: [{ field: 'user_id', op: 'eq', value: userId }],
      orderDesc: 'created_at',
      limit: 50
    }),
    store.list('redemptions', {
      filters: [{ field: 'user_id', op: 'eq', value: userId }],
      orderDesc: 'redeemed_at',
      limit: 25
    }),
    ensureChallengesSeeded(store),
    store.list('user_challenges', {
      filters: [{ field: 'week_key', op: 'eq', value: weekWindow.weekKey }],
      limit: 500
    }),
    store.get('active_trips', userId),
    store.list('sessions', {
      filters: [{ field: 'user_id', op: 'eq', value: userId }],
      limit: 50
    }),
    store.list('friendships', {
      filters: [{ field: 'requester_id', op: 'eq', value: userId }],
      limit: 100
    }),
    store.list('friendships', {
      filters: [{ field: 'addressee_id', op: 'eq', value: userId }],
      limit: 100
    })
  ]);

  let weekPoints = 0;
  let weekSavedKg = 0;
  let weekTrips = 0;
  let lifetimePoints = 0;
  let lifetimeSavedKg = 0;

  for (const t of allUserTrips) {
    const pts = Number(t.points_earned || 0);
    const saved = Number(t.co2_saved_kg || 0);
    lifetimePoints += pts;
    lifetimeSavedKg += saved;
    const createdAt = String(t.created_at || '');
    if (createdAt >= weekWindow.startIso && createdAt <= weekWindow.endIso) {
      weekPoints += pts;
      weekSavedKg += saved;
      weekTrips += 1;
    }
  }

  // Friends & pending requests
  const acceptedRows = [...reqFriendships, ...addFriendships].filter((f) => f.status === 'accepted');
  const incomingRows = addFriendships.filter((f) => f.status === 'pending');
  const outgoingRows = reqFriendships.filter((f) => f.status === 'pending');

  const friends = (
    await Promise.all(
      acceptedRows.map(async (f) => {
        const otherId = f.requester_id === userId ? String(f.addressee_id) : String(f.requester_id);
        const other = await store.get('users', otherId);
        if (!other) return null;
        const stats = await computeWeeklyStatsForUser(store, otherId, weekWindow.startIso, weekWindow.endIso);
        return {
          id: f.$id,
          userId: other.$id,
          name: String(other.name),
          handle: `@${String(other.handle)}`,
          points: stats.points,
          weeklyTripsCount: stats.tripsCount
        };
      })
    )
  )
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));

  const incoming = (
    await Promise.all(
      incomingRows.map(async (r) => {
        const sender = await store.get('users', String(r.requester_id));
        if (!sender) return null;
        const stats = await computeWeeklyStatsForUser(store, sender.$id, weekWindow.startIso, weekWindow.endIso);
        return {
          id: r.$id,
          userId: sender.$id,
          name: String(sender.name),
          handle: `@${String(sender.handle)}`,
          weeklyPoints: stats.points,
          createdAt: String(r.created_at)
        };
      })
    )
  ).filter((x): x is NonNullable<typeof x> => x !== null);

  const outgoing = (
    await Promise.all(
      outgoingRows.map(async (r) => {
        const target = await store.get('users', String(r.addressee_id));
        if (!target) return null;
        return {
          id: r.$id,
          userId: target.$id,
          name: String(target.name),
          handle: `@${String(target.handle)}`,
          createdAt: String(r.created_at)
        };
      })
    )
  ).filter((x): x is NonNullable<typeof x> => x !== null);

  const friendById = new Map(friends.map((f) => [f.userId, f]));

  const challenges = challengeDefs.map((c) => {
    const chId = c.$id;
    const rowsForCh = weekUserChallenges.filter((uc) => uc.challenge_id === chId);
    const mine = rowsForCh.find((uc) => uc.user_id === userId);
    const joinedRows = rowsForCh.filter((uc) => Boolean(uc.joined));
    const totalTrips = joinedRows.reduce((sum, uc) => sum + Number(uc.user_trips || 0), 0);

    const friendsJoined = joinedRows
      .filter((uc) => friendById.has(String(uc.user_id)))
      .map((uc) => {
        const f = friendById.get(String(uc.user_id))!;
        return {
          userId: f.userId,
          name: f.name,
          handle: f.handle,
          userTrips: Number(uc.user_trips || 0),
          completed: Boolean(uc.completed_at)
        };
      });

    const userTrips = Number(mine?.user_trips || 0);
    const targetTrips = Number(c.target_trips || 3);

    return {
      id: chId,
      title: String(c.title),
      subtitle: String(c.subtitle),
      modeFilter: String(c.mode_filter),
      qualifyingLabel: String(c.qualifying_label),
      unitLabel: String(c.unit_label),
      targetTrips,
      bonusPoints: Number(c.bonus_points || 50),
      isFeatured: Boolean(c.is_featured),
      joined: Boolean(mine?.joined),
      userTrips,
      completed: Boolean(mine?.completed_at) || userTrips >= targetTrips,
      completedAt: mine?.completed_at ? String(mine.completed_at) : null,
      bonusAwarded: Boolean(mine?.bonus_awarded),
      participantsCount: joinedRows.length,
      totalTrips,
      friendsJoined
    };
  });

  const activeTrip = activeTripRow
    ? {
        origin: JSON.parse(String(activeTripRow.origin_json)),
        destination: JSON.parse(String(activeTripRow.destination_json)),
        mode: JSON.parse(String(activeTripRow.mode_json)),
        distanceKm: Number(activeTripRow.distance_km),
        startedVia: String(activeTripRow.started_via),
        startedAt: String(activeTripRow.started_at),
        progressFraction: Number(activeTripRow.progress_fraction),
        lastLat: typeof activeTripRow.last_lat === 'number' ? activeTripRow.last_lat : null,
        lastLng: typeof activeTripRow.last_lng === 'number' ? activeTripRow.last_lng : null
      }
    : null;

  return {
    profile: {
      id: userRow.$id,
      shortDeviceTag: userRow.$id.slice(0, 8).toUpperCase(),
      name: String(userRow.name),
      handle: `@${String(userRow.handle)}`,
      rawHandle: String(userRow.handle),
      isDiscoverable: userRow.is_discoverable !== false,
      isGuest: Boolean(userRow.is_anonymous),
      email: userRow.email ? String(userRow.email) : null,
      walletPoints: Number(userRow.wallet_points || 0),
      goalTargetPoints: Number(userRow.goal_target_points || 500),
      onboardingCompleted: Boolean(userRow.onboarding_completed),
      linkedDevicesCount: userSessions.length,
      updatedAt: String(userRow.updated_at)
    },
    weekly: {
      weekKey: weekWindow.weekKey,
      points: weekPoints,
      savedKg: Math.round(weekSavedKg * 10) / 10,
      tripsCount: weekTrips,
      dateRange: weekWindow.dateRange
    },
    lifetime: {
      points: lifetimePoints,
      savedKg: Math.round(lifetimeSavedKg * 10) / 10,
      tripsCount: allUserTrips.length
    },
    activeTrip,
    recentTrips: allUserTrips.slice(0, 50).map((t) => ({ id: t.$id, ...t })),
    ledger: ledgerRows.map((l) => ({ id: l.$id, ...l })),
    redemptions: redemptionRows.map((r) => ({ id: r.$id, ...r })),
    rewardCatalog: REWARD_CATALOG,
    challenges,
    friends,
    friendRequests: { incoming, outgoing },
    config: {
      cartoApiKey
    }
  };
}
