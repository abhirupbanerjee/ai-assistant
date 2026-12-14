/** All per-site SQLite access lives in compat, just like application DB access. */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { hash, compare } from 'bcryptjs';
import { projectDir, releaseDir } from '../../site-hosting/paths';
import { LIMITS, RECORD_ID_PATTERN, SiteError, validateRecord, type SiteManifest } from '../../site-hosting/policy';

const HITS_DDL = 'CREATE TABLE IF NOT EXISTS hits (path TEXT PRIMARY KEY, count INTEGER NOT NULL, last_at INTEGER NOT NULL)';

function dbPath(id: string, previewRevision?: string) {
  return previewRevision ? join(releaseDir(id, previewRevision), 'preview.sqlite') : join(projectDir(id), 'site.sqlite');
}
function usingDb<T>(id: string, previewRevision: string | undefined, fn: (db: Database.Database) => T, create = false): T {
  const db = new Database(dbPath(id, previewRevision), { fileMustExist: !create });
  try {
    db.pragma('busy_timeout = 1000');
    db.pragma('foreign_keys = ON');
    db.pragma('max_page_count = 16384'); // ~64 MiB per DB, independently of row quotas.
    return fn(db);
  } finally { db.close(); }
}
function digest(value: string) { return createHash('sha256').update(value).digest('hex'); }

/** No password or owner account: a short-lived session for a non-loginable,
 * read-only browser probe. The reserved username cannot be provisioned. */
export function openPreviewSmokeSession(id: string, revision: string) {
  if (!revision) throw new SiteError('BUILD_REQUIRED'); // never fall back to live
  const token = randomBytes(32).toString('hex');
  usingDb(id, revision, db => db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM users WHERE id='!smoke'").get() &&
        (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n >= 1000) throw new SiteError('SITE_USER_QUOTA_EXCEEDED', 409);
    db.prepare("INSERT OR IGNORE INTO users VALUES ('!smoke','!smoke','!')").run();
    db.prepare("DELETE FROM sessions WHERE user_id='!smoke' AND expires<=?").run(Date.now());
    if ((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n >= 5000) throw new SiteError('SITE_SESSION_QUOTA_EXCEEDED', 429);
    db.prepare("INSERT INTO sessions VALUES (?, '!smoke', ?)").run(digest(token), Date.now() + 60_000);
  })());
  return token;
}

export function closePreviewSmokeSession(id: string, revision: string, token: string) {
  if (!revision) throw new SiteError('BUILD_REQUIRED');
  usingDb(id, revision, db => db.transaction(() => {
    db.prepare("DELETE FROM sessions WHERE user_id='!smoke' AND (token_hash=? OR expires<=?)").run(digest(token), Date.now());
    db.prepare("DELETE FROM users WHERE id='!smoke' AND NOT EXISTS (SELECT 1 FROM sessions WHERE user_id='!smoke')").run();
  })());
}

function ensureSchema(db: Database.Database) {
  db.exec(`
      CREATE TABLE IF NOT EXISTS records (id TEXT NOT NULL, collection TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '', value TEXT NOT NULL, PRIMARY KEY(collection, id));
      CREATE INDEX IF NOT EXISTS records_owner ON records(collection,user_id);
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
      ${HITS_DDL};
    `);
}

export function initializeSiteDatabase(id: string, manifest: SiteManifest, previewRevision?: string) {
  mkdirSync(previewRevision ? releaseDir(id, previewRevision) : projectDir(id), { recursive: true, mode: 0o700 });
  usingDb(id, previewRevision, db => {
    db.pragma('journal_mode = WAL');
    ensureSchema(db);
    db.transaction(() => {
      const insert = db.prepare('INSERT OR IGNORE INTO records(id,collection,user_id,value) VALUES (?,?,?,?)');
      const count = db.prepare('SELECT COUNT(*) AS n FROM records WHERE collection=?');
      for (const c of manifest.collections) {
        if (c.access !== 'public-read') continue; // private collections never expose owner-seeded data to another user
        for (let i = 0; i < c.seed.length; i++) {
          if ((count.get(c.name) as { n: number }).n >= LIMITS.records) break;
          // Additive seeds: existing live content and visitor records are never overwritten.
          insert.run(`seed-${digest(JSON.stringify(c.seed[i])).slice(0, 32)}`, c.name, '', JSON.stringify(c.seed[i]));
        }
      }
    })();
  }, true);
}
/** The registry publishes `next` only after this FULL-synchronous transaction returns.
 * No directory creation here: an existing immutable draft is required for first deploy.
 * Live account/record/session/hit tables are never replaced or copied. */
export function prepareLiveSeeds(id: string, manifest: SiteManifest, accepted: number, next: number, firstRelease: boolean) {
  if (!Number.isSafeInteger(accepted) || !Number.isSafeInteger(next) || accepted < 0 || next <= accepted) throw new SiteError('INVALID_SEED_EPOCH');
  usingDb(id, undefined, db => {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.transaction(() => {
      ensureSchema(db);
      db.exec(`CREATE TABLE IF NOT EXISTS live_seeds (collection TEXT NOT NULL, id TEXT NOT NULL, epoch INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(collection,id));
        CREATE TABLE IF NOT EXISTS seed_fence (singleton INTEGER PRIMARY KEY CHECK(singleton=1), prepared INTEGER NOT NULL)`);
      const fence = db.prepare('SELECT prepared FROM seed_fence WHERE singleton=1').get() as {prepared: number} | undefined;
      if ((fence?.prepared ?? 0) < accepted) throw new SiteError('LIVE_SEED_STATE_MISSING', 503);
      if (fence && fence.prepared > next) throw new SiteError('SITE_CHANGED_RELOAD', 409);
      // Same version implies the same immutable approved draft. Never rewrite a
      // batch that another process may already have published after lock loss.
      if (fence?.prepared === next) return;
      db.prepare('DELETE FROM live_seeds WHERE epoch > ?').run(accepted);
      const count = db.prepare('SELECT (SELECT count(*) FROM records WHERE collection=?) + (SELECT count(*) FROM live_seeds WHERE collection=?) AS n');
      const exists = db.prepare('SELECT 1 FROM live_seeds WHERE collection=? AND id=? UNION ALL SELECT 1 FROM records WHERE collection=? AND id=?');
      const insert = db.prepare('INSERT INTO live_seeds(collection,id,epoch,value) VALUES (?,?,?,?)');
      for (const c of manifest.collections) {
        if (c.access !== 'public-read') continue;
        let { n } = count.get(c.name, c.name) as {n: number};
        for (const seed of c.seed) {
          const value = JSON.stringify(seed), key = `seed-${digest(value).slice(0, 32)}`;
          if (exists.get(c.name, key, c.name, key)) continue;
          if (++n > LIMITS.records) throw new SiteError('RECORD_QUOTA_EXCEEDED', 409);
          insert.run(c.name, key, next, value);
        }
      }
      db.prepare('INSERT OR REPLACE INTO seed_fence VALUES (1,?)').run(next);
    }).immediate();
  }, firstRelease);
}
export function readSiteRecords(id: string, collection: string, userId: string, previewRevision?: string, seedEpoch = 0) {
  return usingDb(id, previewRevision, db => {
    const rows = (!userId && !previewRevision && seedEpoch > 0
      ? db.prepare(`SELECT id,value FROM (SELECT id,value,0 AS epoch,rowid AS seq FROM records WHERE collection=? AND user_id=''
          UNION ALL SELECT id,value,epoch,rowid AS seq FROM live_seeds WHERE collection=? AND epoch<=?) ORDER BY epoch,seq LIMIT 1000`).all(collection, collection, seedEpoch)
      : db.prepare('SELECT id,value FROM records WHERE collection=? AND user_id=? ORDER BY rowid LIMIT 1000').all(collection, userId)) as Array<{ id: string; value: string }>;
    return rows.map(row => ({ id: row.id, data: JSON.parse(row.value) }));
  });
}
export function writeSiteRecord(id: string, collection: string, userId: string, value: unknown, recordId?: string, previewRevision?: string, seedEpoch = 0) {
  validateRecord(value);
  if (!userId) throw new SiteError('SITE_LOGIN_REQUIRED', 401);
  if (recordId !== undefined && !RECORD_ID_PATTERN.test(recordId)) throw new SiteError('INVALID_RECORD_ID');
  return usingDb(id, previewRevision, db => db.transaction(() => {
    let row: unknown;
    if (recordId) {
      row = db.prepare('UPDATE records SET value=? WHERE id=? AND collection=? AND user_id=? RETURNING id,value').get(JSON.stringify(value), recordId, collection, userId);
      if (!row) throw new SiteError('RECORD_NOT_FOUND', 404);
    } else {
      const count = (!previewRevision && seedEpoch > 0
        ? db.prepare('SELECT (SELECT count(*) FROM records WHERE collection=?) + (SELECT count(*) FROM live_seeds WHERE collection=? AND epoch<=?) AS n').get(collection, collection, seedEpoch)
        : db.prepare('SELECT count(*) AS n FROM records WHERE collection=?').get(collection)) as { n: number };
      if (count.n >= LIMITS.records) throw new SiteError('RECORD_QUOTA_EXCEEDED', 409);
      row = db.prepare('INSERT INTO records(id,collection,user_id,value) VALUES (?,?,?,?) RETURNING id,value').get(randomUUID(), collection, userId, JSON.stringify(value));
    }
    const saved = row as { id: string; value: string };
    return { id: saved.id, data: JSON.parse(saved.value) };
  })());
}
/** Visitor-scoped delete. Seed rows (owner 'seed-…' ids, user_id='') are never visitor-owned, so they are safe. */
export function deleteSiteRecord(id: string, collection: string, userId: string, recordId: string, previewRevision?: string) {
  if (!userId) throw new SiteError('SITE_LOGIN_REQUIRED', 401);
  if (!RECORD_ID_PATTERN.test(recordId)) throw new SiteError('INVALID_RECORD_ID');
  usingDb(id, previewRevision, db => {
    const result = db.prepare('DELETE FROM records WHERE id=? AND collection=? AND user_id=?').run(recordId, collection, userId);
    if (!result.changes) throw new SiteError('RECORD_NOT_FOUND', 404);
  });
}
/** Best-effort page-view counter on the live database; never throws to the request path. */
export function recordSiteHit(id: string, path: string): void {
  usingDb(id, undefined, db => {
    db.exec(HITS_DDL);
    db.prepare('INSERT INTO hits(path,count,last_at) VALUES (?,1,?) ON CONFLICT(path) DO UPDATE SET count=count+1, last_at=?').run(path.slice(0, 180), Date.now(), Date.now());
  });
}
export function readSiteHits(id: string): Array<{ path: string; count: number; last_at: number }> {
  return usingDb(id, undefined, db => {
    db.exec(HITS_DDL);
    return db.prepare('SELECT path,count,last_at FROM hits ORDER BY count DESC LIMIT 100').all() as Array<{ path: string; count: number; last_at: number }>;
  });
}
export function siteSession(id: string, token: string | undefined, previewRevision?: string): string | null {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  return usingDb(id, previewRevision, db => {
    const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires>?').get(digest(token), Date.now()) as { user_id: string } | undefined;
    return session?.user_id ?? null;
  });
}
export async function provisionSiteUser(id: string, username: string, password: string, previewRevision?: string) {
  if (!/^[a-zA-Z0-9@._+-]{3,100}$/.test(username) || password.length < 12 || Buffer.byteLength(password) > 72) throw new SiteError('INVALID_SITE_CREDENTIALS');
  const passwordHash = await hash(password, 12);
  usingDb(id, previewRevision, db => db.transaction(() => {
    const count = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    const existing = db.prepare('SELECT id FROM users WHERE username=?').get(username) as { id: string } | undefined;
    if (!existing && count.n >= 1000) throw new SiteError('SITE_USER_QUOTA_EXCEEDED', 409);
    if (existing) {
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(existing.id);
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash, existing.id);
    } else db.prepare('INSERT INTO users(id,username,password_hash) VALUES (?,?,?)').run(randomUUID(), username, passwordHash);
  })());
}
export async function loginSiteUser(id: string, username: string, password: string, previewRevision?: string): Promise<string> {
  if (typeof username !== 'string' || typeof password !== 'string' || username.length > 100 || Buffer.byteLength(password) > 72) throw new SiteError('INVALID_SITE_CREDENTIALS', 401);
  const key = digest(username);
  const user = usingDb(id, previewRevision, db => db.transaction(() => {
    const now = Date.now();
    db.prepare('DELETE FROM attempts WHERE until<?').run(now);
    db.prepare('DELETE FROM sessions WHERE expires<?').run(now);
    const attempt = db.prepare('SELECT count FROM attempts WHERE key=?').get(key) as { count: number } | undefined;
    const total = db.prepare('SELECT COALESCE(SUM(count),0) AS n FROM attempts').get() as { n: number };
    if ((attempt?.count ?? 0) >= 5 || total.n >= 500) throw new SiteError('SITE_LOGIN_RATE_LIMITED', 429);
    // Sliding window: each failure refreshes the 15-minute lockout horizon.
    db.prepare('INSERT INTO attempts(key,count,until) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1, until=?').run(key, now + 15 * 60_000, now + 15 * 60_000);
    return db.prepare('SELECT id,password_hash FROM users WHERE username=?').get(username) as { id: string; password_hash: string } | undefined;
  })());
  // Unknown usernames also incur password-hashing cost (no cheap account enumeration).
  const dummy = '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYhUoIQbdpsV0ABnZ.gwOQ2yVGHRmhJS';
  const valid = await compare(password, user?.password_hash ?? dummy);
  if (!user || !valid) throw new SiteError('INVALID_SITE_CREDENTIALS', 401);
  const token = randomBytes(32).toString('hex');
  usingDb(id, previewRevision, db => db.transaction(() => {
    // Success clears the throttle: a visitor who signs in correctly is not an attacker.
    db.prepare('DELETE FROM attempts WHERE key=?').run(key);
    const total = db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number };
    if (total.n >= 5000) throw new SiteError('SITE_SESSION_QUOTA_EXCEEDED', 429);
    db.prepare('INSERT INTO sessions(token_hash,user_id,expires) VALUES (?,?,?)').run(digest(token), user.id, Date.now() + 24 * 60 * 60_000);
  })());
  return token;
}
export function logoutSiteUser(id: string, token: string, previewRevision?: string) {
  usingDb(id, previewRevision, db => { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(token)); });
}
