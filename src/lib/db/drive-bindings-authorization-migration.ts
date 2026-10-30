import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export const DRIVE_AUTHORIZATION_MIGRATION_ID = '2026-10-26-drive-authorization-v2';
/** Membership rows are not universal: super-admins represent organizations
 * implicitly. Keep user/org/account and category-tenant FKs; the shared runtime
 * actor check enforces active membership OR explicit super-admin representation.
 * Do not rewrite the already-versioned v1 migration on deployed databases. */
export const DRIVE_AUTHORIZATION_DDL = `
DO $migration$
DECLARE membership_fk RECORD;
BEGIN
  FOR membership_fk IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'drive_bindings'::regclass
      AND confrelid = 'organization_memberships'::regclass AND contype = 'f'
  LOOP
    EXECUTE format('ALTER TABLE drive_bindings DROP CONSTRAINT %I', membership_fk.conname);
  END LOOP;
END
$migration$;`;

export async function migrateDriveBindingAuthorization(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042513)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${DRIVE_AUTHORIZATION_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(DRIVE_AUTHORIZATION_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${DRIVE_AUTHORIZATION_MIGRATION_ID})`.execute(trx);
  });
}
