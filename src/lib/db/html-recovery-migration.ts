import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export async function migrateHtmlRecovery(db: Kysely<DB>) {
  await sql`
    CREATE TABLE IF NOT EXISTS html_checkpoints (
      message_id text PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      thread_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      owner_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
      scope text NOT NULL,
      model text NOT NULL,
      title text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('book','report')),
      outline text NOT NULL,
      total integer NOT NULL CHECK (total BETWEEN 1 AND 12),
      chapters jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_array_length(chapters) <= total),
      lease uuid,
      lease_until timestamptz,
      expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
      output_id integer REFERENCES thread_outputs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS html_checkpoints_expiry ON html_checkpoints(expires_at)
  `.execute(db);
}

export async function migrateArtifactRecovery(db: Kysely<DB>) {
  // Keep existing books, leases and their foreign keys in place.
  await sql`
    ALTER TABLE html_checkpoints
      ADD COLUMN IF NOT EXISTS steps jsonb NOT NULL DEFAULT '[]',
      DROP CONSTRAINT IF EXISTS html_checkpoints_kind_check;
    ALTER TABLE html_checkpoints ADD CONSTRAINT html_checkpoints_kind_check
      CHECK (kind IN ('book','report','artifact'))
  `.execute(db);
}

export async function migrateChatStops(db: Kysely<DB>) {
  await sql`CREATE TABLE IF NOT EXISTS chat_stops (
    thread_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    attempt uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (thread_id, attempt)
  )`.execute(db);
}
