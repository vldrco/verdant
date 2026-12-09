import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DB_PATH = process.env.VERDANT_DB_PATH || join(import.meta.dir, 'verdant.sqlite');
if (DB_PATH !== ':memory:') {
  mkdirSync(dirname(DB_PATH), { recursive: true });
}

export const db = new Database(DB_PATH, { create: true });

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export const WELCOME_STARTER_POINTS = 50;
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year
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

/**
 * Normalize a user handle by trimming, stripping leading '@', and lowercasing.
 */
export function normalizeHandle(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

/**
 * Validate a normalized handle (3-20 lowercase letters, numbers, or underscores).
 */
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

/**
 * Canonical unordered pair key ensuring only one friendship row exists between any two users.
 */
export function buildFriendshipPairKey(userA: string, userB: string): string {
  return userA < userB ? `${userA}:${userB}` : `${userB}:${userA}`;
}

/**
 * Compute current calendar week bounds (Monday 00:00 -> Sunday 23:59 local time)
 * plus a deterministic Monday date key (YYYY-MM-DD) for weekly challenge scoping.
 */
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

function tableHasColumn(tableName: string, columnName: string): boolean {
  const rows = db.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === columnName);
}

function tableExists(tableName: string): boolean {
  return Boolean(
    db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName)
  );
}

/**
 * Upgrade older schema revisions cleanly before running CREATE TABLE IF NOT EXISTS.
 */
function upgradeSchemaIfNeeded(): void {
  // 1. Legacy single-user schema (pre-anonymous-auth)
  if (tableExists('profile') && !tableExists('users')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS active_trips;
      DROP TABLE IF EXISTS trips;
      DROP TABLE IF EXISTS points_ledger;
      DROP TABLE IF EXISTS redemptions;
      DROP TABLE IF EXISTS friends;
      DROP TABLE IF EXISTS challenges;
      DROP TABLE IF EXISTS profile;
      PRAGMA foreign_keys = ON;
    `);
  }

  // 2. Pre-handle multi-user schema: backfill unique handle & is_discoverable
  if (tableExists('users') && !tableHasColumn('users', 'handle')) {
    db.exec('ALTER TABLE users ADD COLUMN handle TEXT;');
    db.exec('ALTER TABLE users ADD COLUMN is_discoverable INTEGER NOT NULL DEFAULT 1;');
    const existingUsers = db.query('SELECT id FROM users').all() as Array<{ id: string }>;
    for (const row of existingUsers) {
      const generated = `guest_${row.id.replaceAll('-', '').slice(0, 6).toLowerCase()}`;
      db.query('UPDATE users SET handle = ? WHERE id = ?').run(generated, row.id);
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users(handle);');
  }

  // 3. Remove obsolete text-based dummy friends table
  if (tableExists('friends')) {
    db.exec('DROP TABLE IF EXISTS friends;');
  }

  // 4. Upgrade legacy challenges / user_challenges to weekly period-scoped schema with targets & bonuses
  if (tableExists('challenges') && !tableHasColumn('challenges', 'target_trips')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS user_challenges;
      DROP TABLE IF EXISTS challenges;
      PRAGMA foreign_keys = ON;
    `);
  } else if (tableExists('user_challenges') && !tableHasColumn('user_challenges', 'week_key')) {
    db.exec('DROP TABLE IF EXISTS user_challenges;');
  }
}

/**
 * Initialize multi-user anonymous-auth, handle, mutual friendship, and weekly challenge SQLite schema.
 */
export function initializeDatabase(): void {
  upgradeSchemaIfNeeded();

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'Guest',
      handle TEXT NOT NULL UNIQUE,
      is_discoverable INTEGER NOT NULL DEFAULT 1,
      is_anonymous INTEGER NOT NULL DEFAULT 1,
      email TEXT UNIQUE,
      wallet_points INTEGER NOT NULL DEFAULT 50,
      goal_target_points INTEGER NOT NULL DEFAULT 500,
      onboarding_completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users(handle);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_label TEXT NOT NULL DEFAULT 'Web browser',
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS email_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_verifications_email_code ON email_verifications(email, code);

    CREATE TABLE IF NOT EXISTS trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      origin_id TEXT NOT NULL,
      origin_name TEXT NOT NULL,
      destination_id TEXT NOT NULL,
      destination_name TEXT NOT NULL,
      mode TEXT NOT NULL,
      distance_km REAL NOT NULL,
      duration_min INTEGER NOT NULL,
      cost_eur REAL NOT NULL,
      co2_kg REAL NOT NULL,
      co2_saved_kg REAL NOT NULL,
      points_earned INTEGER NOT NULL,
      feedback TEXT,
      started_via TEXT NOT NULL DEFAULT 'app',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_trips_user_created ON trips(user_id, created_at);

    CREATE TABLE IF NOT EXISTS active_trips (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      origin_json TEXT NOT NULL,
      destination_json TEXT NOT NULL,
      mode_json TEXT NOT NULL,
      distance_km REAL NOT NULL,
      started_via TEXT NOT NULL DEFAULT 'app',
      started_at TEXT NOT NULL,
      progress_fraction REAL NOT NULL DEFAULT 0.05,
      last_lat REAL,
      last_lng REAL
    );

    CREATE TABLE IF NOT EXISTS points_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      kind TEXT NOT NULL,
      description TEXT NOT NULL,
      trip_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_user ON points_ledger(user_id, id);

    CREATE TABLE IF NOT EXISTS redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reward_id TEXT NOT NULL DEFAULT 'rail-credit-5',
      reward_title TEXT NOT NULL,
      points_spent INTEGER NOT NULL,
      voucher_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      redeemed_at TEXT NOT NULL,
      used_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_redemptions_user ON redemptions(user_id, id);

    CREATE TABLE IF NOT EXISTS challenges (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      mode_filter TEXT NOT NULL DEFAULT 'green',
      qualifying_label TEXT NOT NULL DEFAULT 'Walk, bike, metro or rail',
      unit_label TEXT NOT NULL DEFAULT 'green trips',
      target_trips INTEGER NOT NULL DEFAULT 3,
      bonus_points INTEGER NOT NULL DEFAULT 50,
      is_featured INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS user_challenges (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      week_key TEXT NOT NULL,
      joined INTEGER NOT NULL DEFAULT 0,
      user_trips INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      bonus_awarded INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, challenge_id, week_key)
    );

    CREATE INDEX IF NOT EXISTS idx_user_challenges_week ON user_challenges(challenge_id, week_key, joined);

    CREATE TABLE IF NOT EXISTS friendships (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pair_key TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      responded_at TEXT,
      CHECK (requester_id != addressee_id)
    );

    CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id, status);
    CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id, status);
  `);

  ensureDefaultChallenges();
}

function ensureDefaultChallenges(): void {
  const defaults = [
    {
      id: 'car-free-streak',
      title: 'Car-free streak',
      subtitle: 'Complete 3 low-carbon trips this week.',
      modeFilter: 'green',
      qualifyingLabel: 'Walk, bike, metro or rail',
      unitLabel: 'green trips',
      targetTrips: 3,
      bonusPoints: 50,
      isFeatured: 1,
      sortOrder: 1
    },
    {
      id: 'lisbon-cycle-club',
      title: 'Tagus cycle streak',
      subtitle: 'Log 4 bike rides across Lisbon this week.',
      modeFilter: 'bike',
      qualifyingLabel: 'Bike rides',
      unitLabel: 'bike rides',
      targetTrips: 4,
      bonusPoints: 75,
      isFeatured: 0,
      sortOrder: 2
    },
    {
      id: 'metro-commuters',
      title: 'Metro gate regulars',
      subtitle: 'Track 5 metro or rail trips this week.',
      modeFilter: 'transit',
      qualifyingLabel: 'Metro & rail trips',
      unitLabel: 'transit trips',
      targetTrips: 5,
      bonusPoints: 100,
      isFeatured: 0,
      sortOrder: 3
    }
  ];

  const insert = db.query(
    `INSERT OR IGNORE INTO challenges (
      id, title, subtitle, mode_filter, qualifying_label, unit_label,
      target_trips, bonus_points, is_featured, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const ch of defaults) {
    insert.run(
      ch.id,
      ch.title,
      ch.subtitle,
      ch.modeFilter,
      ch.qualifyingLabel,
      ch.unitLabel,
      ch.targetTrips,
      ch.bonusPoints,
      ch.isFeatured,
      ch.sortOrder
    );
  }
}

export interface UserRow {
  id: string;
  name: string;
  handle: string;
  is_discoverable: number;
  is_anonymous: number;
  email: string | null;
  wallet_points: number;
  goal_target_points: number;
  onboarding_completed: number;
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  device_label: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface TripRow {
  id: number;
  user_id: string;
  origin_id: string;
  origin_name: string;
  destination_id: string;
  destination_name: string;
  mode: string;
  distance_km: number;
  duration_min: number;
  cost_eur: number;
  co2_kg: number;
  co2_saved_kg: number;
  points_earned: number;
  feedback: string | null;
  started_via: string;
  created_at: string;
}

export interface ActiveTripRow {
  user_id: string;
  origin_json: string;
  destination_json: string;
  mode_json: string;
  distance_km: number;
  started_via: string;
  started_at: string;
  progress_fraction: number;
  last_lat: number | null;
  last_lng: number | null;
}

export interface ChallengeQueryRow {
  id: string;
  title: string;
  subtitle: string;
  mode_filter: string;
  qualifying_label: string;
  unit_label: string;
  target_trips: number;
  bonus_points: number;
  is_featured: number;
  joined: number;
  user_trips: number;
  completed_at: string | null;
  bonus_awarded: number;
  participants_count: number;
  all_users_trips: number;
}

export interface FriendshipRow {
  id: number;
  requester_id: string;
  addressee_id: string;
  pair_key: string;
  status: 'pending' | 'accepted';
  created_at: string;
  responded_at: string | null;
}

function generateUniqueGuestHandle(seedId: string): string {
  const base = `guest_${seedId.replaceAll('-', '').slice(0, 6).toLowerCase()}`;
  const exists = db.query('SELECT 1 FROM users WHERE handle = ?').get(base);
  if (!exists) return base;

  for (let i = 0; i < 10; i++) {
    const candidate = `guest_${generateSixDigitCode()}`;
    if (!db.query('SELECT 1 FROM users WHERE handle = ?').get(candidate)) {
      return candidate;
    }
  }
  return `guest_${Date.now().toString(36).slice(-8)}`;
}

/**
 * Create a brand-new anonymous user with a unique auto-generated @handle,
 * starter bonus, and initial device session. No dummy friends are seeded.
 */
export function createAnonymousAccount(deviceLabel = 'Web browser'): {
  userId: string;
  handle: string;
  rawToken: string;
  tokenHash: string;
} {
  const userId = crypto.randomUUID();
  const handle = generateUniqueGuestHandle(userId);
  const rawToken = generateRandomToken(32);
  const tokenHash = hashSecret(rawToken);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  db.transaction(() => {
    db.query(
      `INSERT INTO users (
        id, name, handle, is_discoverable, is_anonymous, email,
        wallet_points, goal_target_points, onboarding_completed, created_at, updated_at
      ) VALUES (?, 'Guest', ?, 1, 1, NULL, ?, 500, 0, ?, ?)`
    ).run(userId, handle, WELCOME_STARTER_POINTS, nowIso, nowIso);

    db.query(
      `INSERT INTO sessions (token_hash, user_id, device_label, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(tokenHash, userId, deviceLabel, nowIso, nowIso, expiresIso);

    db.query(
      `INSERT INTO points_ledger (user_id, delta, balance_after, kind, description, trip_id, created_at)
       VALUES (?, ?, ?, 'welcome_bonus', 'Welcome starter bonus', NULL, ?)`
    ).run(userId, WELCOME_STARTER_POINTS, WELCOME_STARTER_POINTS, nowIso);
  })();

  return { userId, handle, rawToken, tokenHash };
}

/**
 * Resolve an existing device session token, updating last_seen_at when valid.
 */
export function resolveSessionByRawToken(rawToken: string): { user: UserRow; session: SessionRow } | null {
  const tokenHash = hashSecret(rawToken);
  const session = db
    .query('SELECT * FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as SessionRow | null;

  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    db.query('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  const user = db.query('SELECT * FROM users WHERE id = ?').get(session.user_id) as UserRow | null;
  if (!user) return null;

  db.query('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(
    new Date().toISOString(),
    tokenHash
  );

  return { user, session };
}

/**
 * Merge a temporary anonymous guest account into an existing email-verified account,
 * transferring all real trips, trip-earned points, vouchers, weekly challenges, and friendships,
 * then re-pointing the current device session to the target online account.
 */
export function mergeAnonymousUserIntoAccount(
  sourceAnonUserId: string,
  targetUserId: string,
  currentSessionTokenHash: string
): { mergedTripsCount: number; mergedPoints: number } {
  if (sourceAnonUserId === targetUserId) {
    return { mergedTripsCount: 0, mergedPoints: 0 };
  }

  const nowIso = new Date().toISOString();

  return db.transaction(() => {
    const sourceTrips = db
      .query('SELECT * FROM trips WHERE user_id = ? ORDER BY id ASC')
      .all(sourceAnonUserId) as TripRow[];

    let mergedPoints = 0;
    for (const trip of sourceTrips) {
      mergedPoints += trip.points_earned;
    }

    // Transfer trips, redemptions, and active trip (if target has none)
    db.query('UPDATE trips SET user_id = ? WHERE user_id = ?').run(targetUserId, sourceAnonUserId);
    db.query('UPDATE redemptions SET user_id = ? WHERE user_id = ?').run(
      targetUserId,
      sourceAnonUserId
    );

    const targetHasActive = db
      .query('SELECT user_id FROM active_trips WHERE user_id = ?')
      .get(targetUserId);
    if (!targetHasActive) {
      db.query('UPDATE active_trips SET user_id = ? WHERE user_id = ?').run(
        targetUserId,
        sourceAnonUserId
      );
    }

    // Transfer non-welcome ledger entries (real trips, challenge bonuses, redemptions)
    const netNonWelcome = db
      .query(
        `SELECT COALESCE(SUM(delta), 0) AS net_delta
         FROM points_ledger
         WHERE user_id = ? AND kind != 'welcome_bonus'`
      )
      .get(sourceAnonUserId) as { net_delta: number };

    if (netNonWelcome.net_delta !== 0) {
      const targetUser = db
        .query('SELECT wallet_points FROM users WHERE id = ?')
        .get(targetUserId) as { wallet_points: number };
      const updatedWallet = Math.max(0, targetUser.wallet_points + netNonWelcome.net_delta);
      db.query('UPDATE users SET wallet_points = ?, updated_at = ? WHERE id = ?').run(
        updatedWallet,
        nowIso,
        targetUserId
      );

      db.query(
        `INSERT INTO points_ledger (user_id, delta, balance_after, kind, description, trip_id, created_at)
         VALUES (?, ?, ?, 'account_merge', 'Merged progress from guest device', NULL, ?)`
      ).run(targetUserId, netNonWelcome.net_delta, updatedWallet, nowIso);
    }

    // Merge weekly user_challenges cleanly
    const sourceChallenges = db
      .query(
        'SELECT challenge_id, week_key, joined, user_trips, completed_at, bonus_awarded FROM user_challenges WHERE user_id = ?'
      )
      .all(sourceAnonUserId) as Array<{
      challenge_id: string;
      week_key: string;
      joined: number;
      user_trips: number;
      completed_at: string | null;
      bonus_awarded: number;
    }>;

    for (const ch of sourceChallenges) {
      db.query(
        `INSERT INTO user_challenges (user_id, challenge_id, week_key, joined, user_trips, completed_at, bonus_awarded)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, challenge_id, week_key) DO UPDATE SET
           joined = MAX(user_challenges.joined, excluded.joined),
           user_trips = user_challenges.user_trips + excluded.user_trips,
           completed_at = COALESCE(user_challenges.completed_at, excluded.completed_at),
           bonus_awarded = MAX(user_challenges.bonus_awarded, excluded.bonus_awarded)`
      ).run(
        targetUserId,
        ch.challenge_id,
        ch.week_key,
        ch.joined,
        ch.user_trips,
        ch.completed_at,
        ch.bonus_awarded
      );
    }

    // Merge friendships (preserving both accepted and pending without duplicates or self-links)
    const sourceFriendships = db
      .query('SELECT * FROM friendships WHERE requester_id = ? OR addressee_id = ?')
      .all(sourceAnonUserId, sourceAnonUserId) as FriendshipRow[];

    for (const fr of sourceFriendships) {
      const otherId = fr.requester_id === sourceAnonUserId ? fr.addressee_id : fr.requester_id;
      if (otherId === targetUserId) continue;

      const newPairKey = buildFriendshipPairKey(targetUserId, otherId);
      const existing = db
        .query('SELECT * FROM friendships WHERE pair_key = ?')
        .get(newPairKey) as FriendshipRow | null;

      if (existing) {
        if (existing.status === 'pending' && fr.status === 'accepted') {
          db.query("UPDATE friendships SET status = 'accepted', responded_at = ? WHERE id = ?").run(
            fr.responded_at || nowIso,
            existing.id
          );
        }
      } else {
        const nextRequester = fr.requester_id === sourceAnonUserId ? targetUserId : fr.requester_id;
        const nextAddressee = fr.addressee_id === sourceAnonUserId ? targetUserId : fr.addressee_id;
        db.query(
          'UPDATE friendships SET requester_id = ?, addressee_id = ?, pair_key = ? WHERE id = ?'
        ).run(nextRequester, nextAddressee, newPairKey, fr.id);
      }
    }

    // Re-point current device session to the verified online account
    db.query('UPDATE sessions SET user_id = ?, last_seen_at = ? WHERE token_hash = ?').run(
      targetUserId,
      nowIso,
      currentSessionTokenHash
    );

    // Delete the now-empty disposable anonymous user row
    db.query('DELETE FROM users WHERE id = ? AND is_anonymous = 1').run(sourceAnonUserId);

    return { mergedTripsCount: sourceTrips.length, mergedPoints };
  })();
}

/**
 * Assemble complete user-scoped application state from SQLite,
 * with live weekly circle stats, incoming/outgoing friend requests, and real weekly challenge totals.
 */
export function getUserState(userId: string) {
  const userRow = db.query('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
  const weekWindow = getCurrentWeekWindow();

  const weeklyTotals = db
    .query(
      `SELECT
        COALESCE(SUM(points_earned), 0) AS week_points,
        COALESCE(SUM(co2_saved_kg), 0) AS week_saved_kg,
        COUNT(*) AS week_trips
       FROM trips
       WHERE user_id = ? AND created_at >= ? AND created_at <= ?`
    )
    .get(userId, weekWindow.startIso, weekWindow.endIso) as {
    week_points: number;
    week_saved_kg: number;
    week_trips: number;
  };

  const lifetimeTotals = db
    .query(
      `SELECT
        COALESCE(SUM(points_earned), 0) AS total_points,
        COALESCE(SUM(co2_saved_kg), 0) AS total_saved_kg,
        COUNT(*) AS total_trips
       FROM trips
       WHERE user_id = ?`
    )
    .get(userId) as {
    total_points: number;
    total_saved_kg: number;
    total_trips: number;
  };

  const recentTrips = db
    .query('SELECT * FROM trips WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .all(userId) as TripRow[];

  const ledger = db
    .query('SELECT * FROM points_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .all(userId);

  const redemptions = db
    .query('SELECT * FROM redemptions WHERE user_id = ? ORDER BY id DESC LIMIT 25')
    .all(userId);

  // Accepted mutual friends with LIVE weekly points & trip counts
  const acceptedFriends = db
    .query(
      `SELECT
         f.id AS friendship_id,
         u.id AS user_id,
         u.name,
         u.handle,
         COALESCE((
           SELECT SUM(t.points_earned)
           FROM trips t
           WHERE t.user_id = u.id AND t.created_at >= ? AND t.created_at <= ?
         ), 0) AS weekly_points,
         COALESCE((
           SELECT COUNT(*)
           FROM trips t
           WHERE t.user_id = u.id AND t.created_at >= ? AND t.created_at <= ?
         ), 0) AS weekly_trips_count
       FROM friendships f
       JOIN users u ON u.id = CASE
         WHEN f.requester_id = ? THEN f.addressee_id
         ELSE f.requester_id
       END
       WHERE f.status = 'accepted'
         AND (f.requester_id = ? OR f.addressee_id = ?)
       ORDER BY weekly_points DESC, u.name ASC`
    )
    .all(
      weekWindow.startIso,
      weekWindow.endIso,
      weekWindow.startIso,
      weekWindow.endIso,
      userId,
      userId,
      userId
    ) as Array<{
    friendship_id: number;
    user_id: string;
    name: string;
    handle: string;
    weekly_points: number;
    weekly_trips_count: number;
  }>;

  // Incoming pending friend requests (awaiting this user's approval)
  const incomingRequests = db
    .query(
      `SELECT
         f.id,
         u.id AS user_id,
         u.name,
         u.handle,
         f.created_at,
         COALESCE((
           SELECT SUM(t.points_earned)
           FROM trips t
           WHERE t.user_id = u.id AND t.created_at >= ? AND t.created_at <= ?
         ), 0) AS weekly_points
       FROM friendships f
       JOIN users u ON u.id = f.requester_id
       WHERE f.addressee_id = ? AND f.status = 'pending'
       ORDER BY f.id DESC`
    )
    .all(weekWindow.startIso, weekWindow.endIso, userId) as Array<{
    id: number;
    user_id: string;
    name: string;
    handle: string;
    created_at: string;
    weekly_points: number;
  }>;

  // Outgoing pending friend requests (sent by this user, awaiting other user's approval)
  const outgoingRequests = db
    .query(
      `SELECT
         f.id,
         u.id AS user_id,
         u.name,
         u.handle,
         f.created_at
       FROM friendships f
       JOIN users u ON u.id = f.addressee_id
       WHERE f.requester_id = ? AND f.status = 'pending'
       ORDER BY f.id DESC`
    )
    .all(userId) as Array<{
    id: number;
    user_id: string;
    name: string;
    handle: string;
    created_at: string;
  }>;

  const friendUserIds = acceptedFriends.map((f) => f.user_id);

  // Weekly challenges with strictly real database aggregates (starting at 0)
  const challengeRows = db
    .query(
      `SELECT
         c.id,
         c.title,
         c.subtitle,
         c.mode_filter,
         c.qualifying_label,
         c.unit_label,
         c.target_trips,
         c.bonus_points,
         c.is_featured,
         COALESCE(uc.joined, 0) AS joined,
         COALESCE(uc.user_trips, 0) AS user_trips,
         uc.completed_at,
         COALESCE(uc.bonus_awarded, 0) AS bonus_awarded,
         COALESCE((
           SELECT COUNT(*)
           FROM user_challenges auc
           WHERE auc.challenge_id = c.id AND auc.week_key = ? AND auc.joined = 1
         ), 0) AS participants_count,
         COALESCE((
           SELECT SUM(auc.user_trips)
           FROM user_challenges auc
           WHERE auc.challenge_id = c.id AND auc.week_key = ? AND auc.joined = 1
         ), 0) AS all_users_trips
       FROM challenges c
       LEFT JOIN user_challenges uc
         ON uc.challenge_id = c.id AND uc.user_id = ? AND uc.week_key = ?
       ORDER BY c.sort_order ASC, c.id ASC`
    )
    .all(weekWindow.weekKey, weekWindow.weekKey, userId, weekWindow.weekKey) as ChallengeQueryRow[];

  // Identify which accepted friends have joined each challenge this week
  const friendsByChallenge = new Map<
    string,
    Array<{ userId: string; name: string; handle: string; userTrips: number; completed: boolean }>
  >();

  if (friendUserIds.length > 0) {
    const placeholders = friendUserIds.map(() => '?').join(', ');
    const friendChallengeRows = db
      .query(
        `SELECT uc.challenge_id, u.id AS user_id, u.name, u.handle, uc.user_trips, uc.completed_at
         FROM user_challenges uc
         JOIN users u ON u.id = uc.user_id
         WHERE uc.week_key = ? AND uc.joined = 1 AND uc.user_id IN (${placeholders})
         ORDER BY uc.user_trips DESC, u.name ASC`
      )
      .all(weekWindow.weekKey, ...friendUserIds) as Array<{
      challenge_id: string;
      user_id: string;
      name: string;
      handle: string;
      user_trips: number;
      completed_at: string | null;
    }>;

    for (const row of friendChallengeRows) {
      const list = friendsByChallenge.get(row.challenge_id) || [];
      list.push({
        userId: row.user_id,
        name: row.name,
        handle: `@${row.handle}`,
        userTrips: row.user_trips,
        completed: Boolean(row.completed_at)
      });
      friendsByChallenge.set(row.challenge_id, list);
    }
  }

  const activeTripRow = db
    .query('SELECT * FROM active_trips WHERE user_id = ?')
    .get(userId) as ActiveTripRow | null;

  const sessionCountRow = db
    .query('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ?')
    .get(userId) as { cnt: number };

  const activeTrip = activeTripRow
    ? {
        origin: JSON.parse(activeTripRow.origin_json),
        destination: JSON.parse(activeTripRow.destination_json),
        mode: JSON.parse(activeTripRow.mode_json),
        distanceKm: activeTripRow.distance_km,
        startedVia: activeTripRow.started_via,
        startedAt: activeTripRow.started_at,
        progressFraction: activeTripRow.progress_fraction,
        lastLat: activeTripRow.last_lat,
        lastLng: activeTripRow.last_lng
      }
    : null;

  return {
    profile: {
      id: userRow.id,
      shortDeviceTag: userRow.id.slice(0, 8).toUpperCase(),
      name: userRow.name,
      handle: `@${userRow.handle}`,
      rawHandle: userRow.handle,
      isDiscoverable: Boolean(userRow.is_discoverable),
      isGuest: Boolean(userRow.is_anonymous),
      email: userRow.email,
      walletPoints: userRow.wallet_points,
      goalTargetPoints: userRow.goal_target_points,
      onboardingCompleted: Boolean(userRow.onboarding_completed),
      linkedDevicesCount: sessionCountRow.cnt,
      updatedAt: userRow.updated_at
    },
    weekly: {
      weekKey: weekWindow.weekKey,
      points: weeklyTotals.week_points,
      savedKg: Math.round(weeklyTotals.week_saved_kg * 10) / 10,
      tripsCount: weeklyTotals.week_trips,
      dateRange: weekWindow.dateRange
    },
    lifetime: {
      points: lifetimeTotals.total_points,
      savedKg: Math.round(lifetimeTotals.total_saved_kg * 10) / 10,
      tripsCount: lifetimeTotals.total_trips
    },
    activeTrip,
    recentTrips,
    ledger,
    redemptions,
    rewardCatalog: REWARD_CATALOG,
    challenges: challengeRows.map((c) => ({
      id: c.id,
      title: c.title,
      subtitle: c.subtitle,
      modeFilter: c.mode_filter,
      qualifyingLabel: c.qualifying_label,
      unitLabel: c.unit_label,
      targetTrips: c.target_trips,
      bonusPoints: c.bonus_points,
      isFeatured: Boolean(c.is_featured),
      joined: Boolean(c.joined),
      userTrips: c.user_trips,
      completed: Boolean(c.completed_at) || c.user_trips >= c.target_trips,
      completedAt: c.completed_at,
      bonusAwarded: Boolean(c.bonus_awarded),
      participantsCount: c.participants_count,
      totalTrips: c.all_users_trips,
      friendsJoined: friendsByChallenge.get(c.id) || []
    })),
    friends: acceptedFriends.map((f) => ({
      id: f.friendship_id,
      userId: f.user_id,
      name: f.name,
      handle: `@${f.handle}`,
      points: f.weekly_points,
      weeklyTripsCount: f.weekly_trips_count
    })),
    friendRequests: {
      incoming: incomingRequests.map((r) => ({
        id: r.id,
        userId: r.user_id,
        name: r.name,
        handle: `@${r.handle}`,
        weeklyPoints: r.weekly_points,
        createdAt: r.created_at
      })),
      outgoing: outgoingRequests.map((r) => ({
        id: r.id,
        userId: r.user_id,
        name: r.name,
        handle: `@${r.handle}`,
        createdAt: r.created_at
      }))
    }
  };
}

/**
 * Wipe all rows (used cleanly by automated tests).
 */
export function clearAllDatabaseTables(): void {
  db.exec(`
    DELETE FROM email_verifications;
    DELETE FROM sessions;
    DELETE FROM active_trips;
    DELETE FROM trips;
    DELETE FROM points_ledger;
    DELETE FROM redemptions;
    DELETE FROM user_challenges;
    DELETE FROM friendships;
    DELETE FROM users;
    DELETE FROM challenges;
  `);
  ensureDefaultChallenges();
}
