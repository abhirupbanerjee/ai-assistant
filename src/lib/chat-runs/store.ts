import { createHash } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { activeOrganization } from '../active-membership';
import type { StreamEvent } from '@/types';
import { specialistStatus } from '../agent-registry/progress';
import { nextActivity } from './activity';
import type { ChatActivity, ChatRunSnapshot, ChatStreamEvent, Decision } from './types';

type Store = Kysely<DB>;
type Scope = { user: number; org: number | null; thread: string };
type Attempt = Scope & { submission: string };
export type CommitTurn = (tx: Store, id: string) => Promise<void>;

// A submission is never reassigned. Expiry fences off a dead process without
// replaying any model calls or tools whose external outcome may be unknown.
export async function migrateChatRuns(db: Store) {
  await sql`
    CREATE TABLE IF NOT EXISTS chat_runs (
      owner_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
      thread_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      submission_id uuid NOT NULL,
      fingerprint text NOT NULL,
      message_id text REFERENCES messages(id) ON DELETE CASCADE,
      answer_id text REFERENCES messages(id) ON DELETE CASCADE,
      state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','completed','failed','cancelled')),
      status text NOT NULL DEFAULT 'Starting…',
      plan_id text,
      version integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      lease_until timestamptz NOT NULL DEFAULT clock_timestamp() + interval '90 seconds',
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(owner_id,submission_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS chat_runs_active ON chat_runs(thread_id) WHERE state='running';
    CREATE INDEX IF NOT EXISTS chat_runs_history ON chat_runs(thread_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS chat_runs_expiry ON chat_runs(lease_until) WHERE state='running'
  `.execute(db);
}

const scopeWhere = (s: Scope) => sql`owner_id=${s.user} AND thread_id=${s.thread}
  AND organization_id IS NOT DISTINCT FROM ${s.org}::integer`;
const live = (s: Attempt) => sql`${scopeWhere(s)} AND submission_id=${s.submission}::uuid
  AND state='running' AND lease_until>clock_timestamp()`;
const changed = sql`version=version+1, updated_at=clock_timestamp()`;
const interrupted = 'Processing was interrupted. Check saved files before starting again.';

export async function expireChatRuns(db: Store, thread?: string) {
  await sql`UPDATE chat_runs SET state='failed',status=${interrupted},${changed}
    WHERE state='running' AND lease_until<=clock_timestamp()
    ${thread ? sql`AND thread_id=${thread}` : sql``}`.execute(db);
  if (!thread)
    await sql`DELETE FROM chat_runs WHERE message_id IS NULL AND state<>'running'
    AND updated_at<now()-interval '1 day'`.execute(db);
}

async function permitted(db: Store, s: Scope, lock = false) {
  const { rows } = await sql`SELECT 1 FROM threads t WHERE t.id=${s.thread} AND t.user_id=${s.user}
    AND (t.organization_id IS NULL OR t.organization_id=${s.org}::integer)
    AND (${s.org}::integer IS NULL OR EXISTS(SELECT 1 FROM organizations WHERE id=${s.org} AND status='active'))
    ${lock ? sql`FOR UPDATE OF t` : sql``}`.execute(db);
  return rows.length > 0 && (await activeOrganization(db, s.user)) === s.org;
}

// Approval payloads can contain sensitive arguments. Keep them with the live
// resolver in the app process, never in the history table or a public event log.
type ActivityUpdate = { version: number; activity: ChatActivity };
const root = globalThis as typeof globalThis & {
  chatDecisions?: Map<string, Decision>;
  chatActivity?: Map<string, ActivityUpdate>;
};
const decisions = (root.chatDecisions ??= new Map<string, Decision>());
// The same long-lived process owns the producer and the live approvals.
// Keep display details out of persistent history, including after completion.
const activityByRun = (root.chatActivity ??= new Map<string, ActivityUpdate>());
const key = (s: Attempt) => s.user + '/' + s.submission;

export async function readChatRun(db: Store, scope: Scope, submission?: string, message?: string) {
  if (!(await permitted(db, scope))) return undefined;
  const {
    rows: [row],
  } = await sql<ChatRunSnapshot & { expired: boolean }>`SELECT
    state='running' AND lease_until<=clock_timestamp() AS expired,thread_id AS "threadId",submission_id AS "submissionId",
    message_id AS "messageId",answer_id AS "answerId",state,status,version,plan_id AS "planId",updated_at AS "updatedAt"
    FROM chat_runs WHERE ${scopeWhere(scope)}
      ${
        submission
          ? sql`AND submission_id=${submission}::uuid`
          : sql`AND (state='running' OR message_id=${message ?? null})`
      }
    ORDER BY (state='running') DESC, created_at DESC LIMIT 1`.execute(db);
  if (row) {
    // Reads stay read-only. An expired worker is already fenced by live(),
    // even before the sweeper or the next submission records its failure.
    const { expired, ...snapshot } = row;
    if (expired) return { ...snapshot, state: 'failed' as const, status: interrupted };
    if (snapshot.state === 'running') {
      const id = key({ ...scope, submission: snapshot.submissionId });
      snapshot.decision = decisions.get(id);
      const update = activityByRun.get(id);
      if (update?.version === snapshot.version) snapshot.activity = update.activity;
    }
    return snapshot;
  }
  // Older Consulting failures have only a registry receipt. Never infer a
  // successful answer from 'completed' (the final writer runs after the team).
  if (!submission && message) {
    const {
      rows: [legacy],
    } = await sql<ChatRunSnapshot>`SELECT r.thread_id AS "threadId",r.request_id AS "submissionId",
      r.message_id AS "messageId",NULL AS "answerId",'failed' AS state,0 AS version,NULL AS "planId",
      r.finished_at AS "updatedAt",concat(r.name,' stopped at step ',s.step,' because the connection closed. See Run history.') AS status
      FROM agent_runs r JOIN agent_run_steps s ON s.run_id=r.id
      WHERE r.user_id=${scope.user} AND r.thread_id=${scope.thread} AND r.surface='chat'
      AND r.organization_id IS NOT DISTINCT FROM ${scope.org}::integer AND r.message_id=${message}
      AND r.status='failed' AND s.failure_code='disconnected' ORDER BY r.created_at DESC LIMIT 1`.execute(db);
    if (legacy) return legacy;
  }
  return null;
}

export async function claimChatRun(db: Store, s: Attempt, input: unknown) {
  const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const admitted = await db.transaction().execute(async (tx) => {
    if (!(await permitted(tx, s, true))) throw Error('Conversation unavailable.');
    await expireChatRuns(tx, s.thread);
    const {
      rows: [prior],
    } = await sql<{ fingerprint: string }>`SELECT fingerprint FROM chat_runs
      WHERE ${scopeWhere(s)} AND submission_id=${s.submission}::uuid`.execute(tx);
    if (prior?.fingerprint === digest) return null;
    if (prior) throw Error('This submission has already been used.');
    const { rows } = await sql`INSERT INTO chat_runs(owner_id,organization_id,thread_id,submission_id,fingerprint)
      SELECT ${s.user},${s.org},${s.thread},${s.submission}::uuid,${digest}
      WHERE NOT EXISTS(SELECT 1 FROM chat_stops WHERE thread_id=${s.thread} AND attempt=${s.submission}::uuid
        AND created_at>now()-interval '1 hour') ON CONFLICT DO NOTHING RETURNING submission_id`.execute(tx);
    if (!rows.length)
      throw Error(
        'This conversation is already processing a request or was stopped. Reopen it to check progress.',
      );
    return true;
  });
  // Start the heartbeat only after the admission transaction commits.
  return admitted ? new ChatRun(db, s) : null;
}

export class ChatRun {
  private readonly abort = new AbortController();
  readonly signal = this.abort.signal;
  private readonly timer: ReturnType<typeof setInterval>;
  private pending = Promise.resolve();
  private progressVersion = 0;
  private activity?: ChatActivity;
  private activityTime = 0;
  private label = '';
  private failure = 'The response could not be completed. Check saved files before trying again.';
  private busy = false;
  private ended = false;
  private plan: string | null = null;

  constructor(
    private db: Store,
    private s: Attempt,
  ) {
    this.timer = setInterval(async () => {
      if (this.busy || this.ended) return;
      this.busy = true;
      try {
        await this.check();
        await sql`UPDATE chat_runs SET lease_until=clock_timestamp()+interval '90 seconds'
          WHERE ${live(s)}`.execute(db);
      } catch {
        this.abort.abort();
      } finally {
        this.busy = false;
      }
    }, 10000);
    this.timer.unref();
  }

  check = async () => {
    this.signal.throwIfAborted();
    if (this.ended) return;
    if (
      !(await sql`SELECT 1 FROM chat_runs WHERE ${live(this.s)}`.execute(this.db)).rows.length ||
      !(await permitted(this.db, this.s))
    ) {
      this.abort.abort();
      this.signal.throwIfAborted();
    }
  };

  // Called inside the same transaction as the corresponding message insert.
  accept: CommitTurn = async (tx, id) => {
    this.signal.throwIfAborted();
    if (!(await permitted(tx, this.s))) throw Error('Conversation unavailable.');
    const { rows } = await sql<{ version: number }>`UPDATE chat_runs SET message_id=${id},status='Reading sources…',${changed}
      WHERE ${live(this.s)} AND message_id IS NULL AND EXISTS
        (SELECT 1 FROM messages WHERE id=${id} AND thread_id=${this.s.thread} AND role='user')
      RETURNING version`.execute(tx);
    if (!rows.length) throw Error('This request is no longer active.');
    this.progressVersion = rows[0].version;
    this.label = 'Reading sources…';
  };

  publish: CommitTurn = async (tx, id) => {
    this.signal.throwIfAborted();
    if (!(await permitted(tx, this.s))) throw Error('Conversation unavailable.');
    const { rows } = await sql`UPDATE chat_runs SET answer_id=${id},state='completed',status='Completed',${changed}
      WHERE ${live(this.s)} AND message_id IS NOT NULL AND EXISTS
        (SELECT 1 FROM messages WHERE id=${id} AND thread_id=${this.s.thread} AND role='assistant')
      RETURNING submission_id`.execute(tx);
    if (!rows.length) throw Error('This request is no longer active.');
  };

  progress(event: StreamEvent): ChatStreamEvent {
    if (this.ended) return event;
    let label: string | undefined;
    switch (event.type) {
      case 'user_message_saved':
        return { ...event, progressVersion: this.progressVersion };
      case 'specialist':
        label = specialistStatus(event);
        if (event.state === 'failed' || event.state === 'blocked')
          this.failure = event.name + ' stopped. Check Agents & teams → Run history.';
        break;
      case 'status':
        label =
          event.phase === 'rag'
            ? 'Reading sources…'
            : event.phase === 'generating'
              ? 'Writing the response…'
              : event.phase === 'tools'
                ? 'Working on your request…'
                : undefined;
        break;
      case 'tool_start':
        label = event.displayName + '…';
        break;
      case 'tool_end':
        label = 'Preparing the response…';
        break;
      case 'agent_plan_created':
        this.plan = event.plan_id;
        label = 'Executing plan…';
        break;
      case 'agent_task_started':
        label = 'Working on task ' + event.task_id + '…';
        break;
      case 'agent_paused':
        label = 'Plan paused';
        break;
      case 'agent_resumed':
        label = 'Executing plan…';
        break;
      case 'hitl_plan_approval':
      case 'subagent_human_approval_needed':
      case 'hitl_preflight':
        decisions.set(key(this.s), event);
        label = 'Waiting for your input';
        break;
      case 'chunk':
        label = 'Writing the response…';
        break;
    }
    // A tool finishing, skill loading or operation arriving can change the
    // expanded panel even if the specialist stays on the same step.
    const time = Math.max(Date.now(), this.activityTime + 0.01);
    const activity = this.progressVersion ? nextActivity(this.activity, event, time) : undefined;
    if ((!label || label === this.label) && activity === this.activity) return event;
    if (label && label !== 'Waiting for your input') decisions.delete(key(this.s));
    this.activity = activity;
    this.activityTime = time;
    this.label = label ?? this.label;
    const status = this.label.slice(0, 160);
    const plan = this.plan;
    // This turn has one producer. Stamp the live event and the queued write
    // together, so even a delayed or skipped write cannot reverse their order.
    const progressVersion = ++this.progressVersion;
    this.pending = this.pending
      .then(async () => {
        const result = await sql`UPDATE chat_runs SET status=${status},plan_id=${plan},
          version=${progressVersion},updated_at=clock_timestamp()
          WHERE ${live(this.s)} AND version<${progressVersion}`.execute(this.db);
        if (activity && result.numAffectedRows && !this.ended)
          activityByRun.set(key(this.s), { version: progressVersion, activity });
      })
      .catch(() => console.warn('[Chat] Could not update progress.'));
    return { ...event, progressVersion };
  }

  async close() {
    this.ended = true;
    clearInterval(this.timer);
    decisions.delete(key(this.s));
    activityByRun.delete(key(this.s));
    await this.pending;
    // Completion and explicit Stop already committed their terminal states.
    await sql`UPDATE chat_runs SET state='failed',status=${this.failure},${changed}
      WHERE ${scopeWhere(this.s)} AND submission_id=${this.s.submission}::uuid AND state='running'`.execute(
      this.db,
    );
  }
}

// Lock the same thread as admission. If Stop beats admission, the marker
// rejects it. If publication wins first its answer stays completed.
export async function cancelRun(db: Store, s: Attempt) {
  const { thread, submission: attempt } = s;
  return db.transaction().execute(async (tx) => {
    if (!(await permitted(tx, s, true))) return false;
    await sql`INSERT INTO chat_stops(thread_id,attempt) VALUES (${thread},${attempt}::uuid)
      ON CONFLICT DO NOTHING`.execute(tx);
    const cancelled = await sql`UPDATE chat_runs SET state='cancelled',status='Stopped',${changed}
      WHERE ${scopeWhere(s)} AND submission_id=${attempt}::uuid AND state='running' RETURNING 1`.execute(tx);
    await sql`DELETE FROM chat_stops WHERE created_at<now()-interval '1 hour'`.execute(tx);
    if (!cancelled.rows.length) {
      const delivered = await sql`SELECT 1 FROM chat_runs WHERE ${scopeWhere(s)}
        AND submission_id=${attempt}::uuid AND state='completed'`.execute(tx);
      if (delivered.rows.length) return 'delivered' as const;
    }
    return true;
  });
}
