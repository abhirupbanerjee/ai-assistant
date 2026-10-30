import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export const DRIVE_BINDINGS_MIGRATION_ID = '2026-10-25-drive-bindings-v1';
export const DRIVE_BINDINGS_DDL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_drive_category_tenant ON categories(id, organization_id);
CREATE TABLE IF NOT EXISTS drive_bindings (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  provider TEXT NOT NULL CHECK (provider IN ('google_drive', 'onedrive')),
  category_id INTEGER NOT NULL,
  resource_ids TEXT NOT NULL CHECK (jsonb_typeof(resource_ids::jsonb) = 'array' AND jsonb_array_length(resource_ids::jsonb) BETWEEN 1 AND 12),
  account_id TEXT NOT NULL REFERENCES user_connected_accounts(id) ON DELETE CASCADE,
  account_fingerprint TEXT NOT NULL CHECK (account_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (category_id, organization_id) REFERENCES categories(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, organization_id) REFERENCES organization_memberships(user_id, organization_id)
);
CREATE INDEX IF NOT EXISTS idx_drive_bindings_owner ON drive_bindings(owner_id, organization_id);
CREATE INDEX IF NOT EXISTS idx_drive_bindings_account ON drive_bindings(account_id);`;

export async function migrateDriveBindings(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042513)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${DRIVE_BINDINGS_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(DRIVE_BINDINGS_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${DRIVE_BINDINGS_MIGRATION_ID})`.execute(trx);
  });
}
