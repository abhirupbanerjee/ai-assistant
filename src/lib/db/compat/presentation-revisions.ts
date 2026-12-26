import { sql, type Kysely } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { DB } from '../db-types';
import { activeOrganization } from '../../active-membership';
import { decrypt, encrypt, isEncryptionConfigured } from '../../encryption';
import { readPrivateFile } from '../../artifact-preview/source';
import { getOutputDirectory } from '../../output-directory';
import { fingerprint } from '../../pptxgen/disposition';
import { baseFor, needs, type Base, type SavedPlan } from '../../pptxgen/revisions';
import { editRequest, type DeckLabel, type DeckTarget } from '../../pptxgen/selection';
import { releasable } from '../../pptxgen/policy';
import type { PresentationReview } from '@/types/pptx-gen';
import type { Topic } from '../../agent-registry/requirements';

type Store = Kysely<DB>;
export type Actor = { thread: string; owner: number; org: number | null };
export type DeckRun = Actor & {
  attempt: string;
  dependencies: string;
  base?: Base;
  topics: Topic[];
  closed?: boolean;
};
export const enabled = () => process.env.PRESENTATION_REVISIONS !== 'false';
const canStore = () =>
  isEncryptionConfigured() && /^[0-9a-f]{64}$/i.test(process.env.DATA_SOURCE_ENCRYPTION_KEY ?? '');
const invalid =
  'This presentation has changed or is no longer available. Reload the chat and select the current file.';

// Recheck on every load and again in the transaction that makes the attachment visible.
// Stale project sources invalidate the edit instead of reusing old facts.
async function scope(db: Store, a: Actor) {
  if ((await activeOrganization(db, a.owner)) !== a.org) needs(invalid);
  const r = (
    await sql<{
      binding: unknown;
    }>`SELECT jsonb_build_array(t.organization_id,sp.revision,pc.project,p.version,
 (SELECT jsonb_agg(jsonb_build_array(id,digest,revision) ORDER BY id) FROM current_project_files WHERE project=p.id),
 (SELECT jsonb_agg(jsonb_build_array(term,version,digest,state) ORDER BY term,version) FROM project_term_versions WHERE project=p.id),
 (SELECT jsonb_agg(jsonb_build_array(id,file_size,uploaded_at) ORDER BY id) FROM thread_uploads WHERE thread_id=t.id),
 (SELECT jsonb_agg(jsonb_build_array(c.category_id,s.is_active) ORDER BY c.category_id) FROM thread_categories c LEFT JOIN user_subscriptions s ON c.category_id=s.category_id AND s.user_id=t.user_id WHERE c.thread_id=t.id)
 ) binding FROM threads t LEFT JOIN thread_source_policies sp ON sp.thread_id=t.id
 LEFT JOIN project_chats pc ON pc.thread=t.id LEFT JOIN private_projects p ON pc.project=p.id
 WHERE t.id=${a.thread} AND t.user_id=${a.owner}
 AND (t.organization_id IS NULL OR t.organization_id IS NOT DISTINCT FROM ${a.org}::integer)
 AND (sp.thread_id IS NULL OR sp.policy::jsonb->>'mode'='auto')
 AND (pc.project IS NULL OR (p.owner=t.user_id AND p.org IS NOT DISTINCT FROM ${a.org}::integer))
 AND to_regclass('presentation_revisions') IS NOT NULL`.execute(db)
  ).rows[0];
  if (!r) needs(invalid);
  return fingerprint(r.binding);
}
export async function startRun(db: Store, actor: Actor, attempt: string, topics: Topic[]): Promise<DeckRun> {
  return { ...actor, attempt, topics, dependencies: await scope(db, actor) };
}
export async function labels(db: Store, a: Actor): Promise<DeckLabel[]> {
  if (!enabled()) return [];
  const binding = await scope(db, a);
  const rows =
    await sql<DeckLabel>`SELECT r.id revision,r.series,r.ordinal,r.output_id AS output,r.digest,r.disposition,s.latest AS head,
 (r.payload IS NOT NULL AND r.dependencies=${binding} AND ${canStore()}) AS editable
 FROM presentation_series s JOIN presentation_revisions r ON r.series=s.id JOIN thread_outputs o ON o.id=r.output_id
 WHERE s.owner=${a.owner} AND s.thread_id=${a.thread} AND s.org IS NOT DISTINCT FROM ${a.org}::integer
 AND o.thread_id=s.thread_id AND o.file_type='pptx' AND (o.expires_at IS NULL OR o.expires_at>now()) ORDER BY r.created_at DESC`.execute(
      db,
    );
  return rows.rows;
}
export async function loadBase(
  db: Store,
  run: DeckRun,
  task: string,
  target?: DeckTarget,
  comments: { artifactId: string; artifactType: string; pageNumber?: number }[] = [],
) {
  const notes = comments.filter((c) => c.artifactType === 'pptx'),
    ids = new Set(notes.map((c) => Number(c.artifactId)));
  if (!target && !editRequest(task) && !notes.length) return;
  if (ids.size > 1 || (target && ids.size && !ids.has(target.output)))
    needs('The selected presentation and comment targets differ. Select one file.');
  const choices = await labels(db, run);
  const output = target?.output ?? [...ids][0];
  if (output == null && choices.length === 1) {
    const other = await db
      .selectFrom('thread_outputs')
      .select('id')
      .where('thread_id', '=', run.thread)
      .where('file_type', '=', 'pptx')
      .where('id', '!=', choices[0].output)
      .where(sql<boolean>`(expires_at is null or expires_at>now())`)
      .executeTakeFirst();
    if (other) needs('Choose the presentation to revise. This chat contains more than one file.');
  }
  const chosen =
    output != null ? choices.find((c) => c.output === output) : choices.length === 1 ? choices[0] : undefined;
  if (!chosen) {
    needs(
      choices.length > 1
        ? 'Select the presentation version to revise above the composer.'
        : 'No editable version is available. Open the original and explicitly request a new copy.',
    );
  }
  if (
    !chosen.editable ||
    (target &&
      (chosen.revision !== target.revision || chosen.digest !== target.digest || chosen.head !== target.head))
  )
    needs(invalid);
  const row = (
    await sql<{ payload: string; checksum: string; filepath: string; version: number }>`
 SELECT r.payload,r.checksum,o.filepath,r.version FROM presentation_revisions r
 JOIN presentation_series s ON s.id=r.series JOIN thread_outputs o ON o.id=r.output_id
 WHERE r.id=${chosen.revision} AND r.output_id=${chosen.output} AND r.dependencies=${run.dependencies}
 AND s.thread_id=${run.thread} AND s.owner=${run.owner} AND s.org IS NOT DISTINCT FROM ${run.org}::integer
 AND o.thread_id=s.thread_id AND o.file_type='pptx' AND (o.expires_at IS NULL OR o.expires_at>now())`.execute(
      db,
    )
  ).rows[0];
  if (!row || !row.payload || row.version !== 1) needs(invalid);
  const bytes = await readPrivateFile(getOutputDirectory(), row.filepath, 80 * 1024 * 1024);
  if (fingerprint(bytes) !== chosen.digest) needs(invalid);
  const raw = decrypt(row.payload);
  if (fingerprint(raw) !== row.checksum) needs(invalid);
  const state = JSON.parse(raw);
  if (
    state.id !== chosen.revision ||
    state.digest !== chosen.digest ||
    state.scope !== run.dependencies ||
    state.thread !== run.thread ||
    state.owner !== run.owner ||
    state.org !== run.org ||
    !state.data?.scenes?.length ||
    state.data.scenes.length !== state.data.deck?.slides?.length ||
    !state.data.pages?.length
  )
    needs(invalid);
  run.base = baseFor(
    chosen,
    state.data,
    bytes,
    task,
    notes.flatMap((c) => (c.pageNumber ? [c.pageNumber] : [])),
  );
}
export function operation(run: DeckRun, slot: string | number) {
  const key = fingerprint([run.org, run.owner, run.thread, run.attempt, slot]);
  return [
    key.slice(0, 8),
    key.slice(8, 12),
    '4' + key.slice(13, 16),
    'a' + key.slice(17, 20),
    key.slice(20, 32),
  ].join('-');
}
export function prepareRecord(
  run: DeckRun,
  op: string,
  review: PresentationReview,
  data?: SavedPlan,
  failure?: import('../../pptxgen/revisions').SnapshotFailure,
) {
  const id = randomUUID(),
    base = run.base?.label,
    series = base?.series ?? randomUUID(),
    digest = review.digest!;
  let payload: string | null = null,
    checksum: string | null = null;
  let reason: string | undefined;
  if (!enabled()) reason = 'disabled';
  else if (!canStore()) reason = 'encryption_unavailable';
  else if (!data) reason = failure ?? 'snapshot_failed';
  else {
    const raw = JSON.stringify({
      id,
      scope: run.dependencies,
      thread: run.thread,
      owner: run.owner,
      org: run.org,
      digest,
      data,
    });
    if (Buffer.byteLength(raw) > 1500000) reason = 'size_limit';
    else if (
      /(?:data:[^;,]+;base64|file:\/\/|\/tmp\/|\/home\/|[?&](?:token|key|signature|sig|x-amz-signature)=|Bearer\s+[\w.-]+|-----BEGIN [A-Z ]*PRIVATE KEY)/i.test(
        raw,
      )
    )
      reason = 'excluded_content';
    else {
      try {
        payload = encrypt(raw);
        checksum = fingerprint(raw);
      } catch {
        reason = 'encryption_failed';
      }
    }
  }
  if (base && !payload) needs('This edit cannot be saved with revision history. The original is unchanged.');
  const disposition = review.receipt?.disposition ?? 'Draft';
  const verified = releasable(review, digest);
  let retained = true;
  return {
    id,
    get reason() {
      return retained ? reason : 'registration_failed';
    },
    get editable() {
      return retained && !!payload;
    },
    get retained() {
      return retained;
    },
    async bind(db: Store, output: number) {
      if (run.closed || !enabled()) needs(invalid);
      const thread = await db
        .selectFrom('threads')
        .select('id')
        .where('id', '=', run.thread)
        .where('user_id', '=', run.owner)
        .forUpdate()
        .executeTakeFirst();
      if (!thread || (await scope(db, run)) !== run.dependencies) needs(invalid);
      await db
        .selectFrom('thread_outputs')
        .select('id')
        .where('id', '=', output)
        .where('thread_id', '=', run.thread)
        .where('file_type', '=', 'pptx')
        .executeTakeFirstOrThrow();
      // A fresh attachment may survive an unavailable metadata store. Never
      // downgrade an edit, authorization failure or duplicate operation.
      if (!base) await sql`SAVEPOINT bind_presentation`.execute(db);
      try {
        if (!base)
          await db
            .insertInto('presentation_series')
            .values({
              id: series,
              owner: run.owner,
              thread_id: run.thread,
              org: run.org,
              latest: null,
              verified: null,
            })
            .execute();
        const current = await db
          .selectFrom('presentation_series')
          .selectAll()
          .where('id', '=', series)
          .forUpdate()
          .executeTakeFirstOrThrow();
        if (
          current.owner !== run.owner ||
          current.thread_id !== run.thread ||
          current.org !== run.org ||
          current.latest !== (base?.head ?? null)
        )
          needs(invalid);
        if (base) {
          const parent = await db
            .selectFrom('presentation_revisions as r')
            .innerJoin('thread_outputs as o', 'r.output_id', 'o.id')
            .select(['o.filepath', 'r.dependencies', 'o.expires_at'])
            .where('r.id', '=', base.revision)
            .where('r.series', '=', series)
            .where('o.thread_id', '=', run.thread)
            .where('o.file_type', '=', 'pptx')
            .where('r.digest', '=', base.digest)
            .forUpdate()
            .executeTakeFirst();
          if (
            !parent ||
            parent.dependencies !== run.dependencies ||
            (parent.expires_at && Date.parse(parent.expires_at) <= Date.now()) ||
            fingerprint(await readPrivateFile(getOutputDirectory(), parent.filepath, 80 * 1024 * 1024)) !==
              base.digest
          )
            needs(invalid);
        }
        const ordinal = current.ordinal + 1;
        await db
          .insertInto('presentation_revisions')
          .values({
            id,
            series,
            ordinal,
            parent: base?.revision ?? null,
            output_id: output,
            operation: op,
            digest,
            dependencies: run.dependencies,
            disposition,
            payload,
            checksum,
          })
          .execute();
        await db
          .updateTable('presentation_series')
          .set({ latest: id, ordinal, ...(verified ? { verified: id } : {}) })
          .where('id', '=', series)
          .execute();
        if (!base) await sql`RELEASE SAVEPOINT bind_presentation`.execute(db);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (base || !code || !['42P01', '42703', '22001', '54000'].includes(code)) throw error;
        await sql`ROLLBACK TO SAVEPOINT bind_presentation`.execute(db);
        retained = false;
      }
    },
  };
}
export async function pruneExpired(db: Store) {
  await sql`DELETE FROM presentation_revisions r USING thread_outputs o WHERE r.output_id=o.id AND o.expires_at<=now()`.execute(
    db,
  );
}
