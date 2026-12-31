import { getRequestContext } from '../../request-context';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { getReadyDb } from '../../db/kysely';
import type { DB } from '../../db/db-types';
import type { BookChapter } from './types';

export type Step = {
  name: string;
  raw: string;
  result?: string;
  output?: number;
  digest?: string;
  uploads?: number[];
  site?: { id: string; revision: string; version: number };
  imageBrief?: import('../../image-gen/delivery').ImageBrief;
  imageStarted?: boolean;
  imageIntent?: import('../../image-gen/intent').OutputIntent;
  failed?: boolean;
};
type Identity = {
  messageId: string;
  threadId: string;
  owner: number;
  organization?: number | null;
  categories: number[];
};
type Plan = { title: string; kind: 'book' | 'report' | 'artifact'; outline: string; model: string };
type State = Plan & { steps: Step[]; chapters: BookChapter[]; total: number; output_id: number | null };

export async function pendingHtml(threadId: string, messageId: string, organization?: number | null) {
  const { rows } = await sql`
    SELECT c.message_id AS "messageId", c.kind, c.title AS label,
      CASE WHEN c.kind='artifact' THEN jsonb_array_length(c.steps) ELSE c.total END AS total,
      CASE WHEN c.kind='artifact' THEN (SELECT count(*)::int FROM jsonb_array_elements(c.steps) s
        WHERE s ? 'output' OR s ? 'result' OR s ? 'site') ELSE jsonb_array_length(c.chapters) END AS completed,
      c.model, c.lease_until > now() AS busy
    FROM html_checkpoints c JOIN threads t ON t.id=c.thread_id AND t.user_id=c.owner_id
    WHERE c.thread_id=${threadId} AND c.message_id=${messageId}
      AND c.organization_id IS NOT DISTINCT FROM ${organization ?? null}::integer AND c.expires_at>now()
      AND (c.kind <> 'artifact' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(c.steps) s WHERE NOT (s ? 'failed')
      ))
  `.execute(await getReadyDb());
  return rows[0] ?? null;
}

// A lease spans generation, review and saving the assistant message. All writes
// are fenced by the lease token, including registration of the output file.
export class HtmlRecovery {
  readonly token = randomUUID();
  state?: State;
  private timer?: ReturnType<typeof setInterval>;
  private readonly scope: string;
  constructor(private readonly id: Identity) {
    this.scope = JSON.stringify([...id.categories].sort((a, b) => a - b));
  }

  private guard() {
    return sql`message_id=${this.id.messageId} AND lease=${this.token}::uuid AND lease_until>now()`;
  }

  async claim(plan?: Plan & { total: number; steps?: Step[] }) {
    const db = await getReadyDb();
    const { messageId, threadId, owner, organization } = this.id;
    if (this.state) throw Error('This document is already in progress.');
    const result = await db.transaction().execute(async (tx) => {
      if (plan) {
        const inserted = await sql`INSERT INTO html_checkpoints
          (message_id, thread_id, owner_id, organization_id, scope, model, title, kind, outline, total, steps)
          SELECT m.id,t.id,t.user_id,${organization ?? null},${this.scope},${plan.model},${plan.title},
            ${plan.kind},${plan.outline},${plan.total},${JSON.stringify(plan.steps ?? [])}::jsonb
          FROM messages m JOIN threads t ON t.id=m.thread_id
          WHERE m.id=${messageId} AND m.role='user' AND t.id=${threadId} AND t.user_id=${owner}
          ON CONFLICT DO NOTHING RETURNING message_id`.execute(tx);
        if (!inserted.rows.length) throw Error('Cannot start another export for this message.');
      }
      const updated = await sql<State>`UPDATE html_checkpoints c
        SET lease=${this.token}::uuid, lease_until=now()+interval '30 seconds'
        WHERE message_id=${messageId} AND thread_id=${threadId} AND owner_id=${owner}
          AND organization_id IS NOT DISTINCT FROM ${organization ?? null}::integer
          AND scope=${this.scope} AND expires_at>now() AND (lease_until IS NULL OR lease_until<=now())
          AND EXISTS (SELECT 1 FROM threads t WHERE t.id=c.thread_id AND t.user_id=c.owner_id)
          AND message_id=(SELECT id FROM messages WHERE thread_id=${threadId} ORDER BY created_at DESC,id DESC LIMIT 1)
        RETURNING title, kind, outline, model, total, chapters, output_id, steps`.execute(tx);
      if (!updated.rows[0])
        throw Error('The export is busy or no longer available. Reload this conversation.');
      return updated.rows[0];
    });
    this.state = result;
    this.timer = setInterval(() => {
      void sql`UPDATE html_checkpoints SET lease_until=now()+interval '30 seconds'
        WHERE ${this.guard()}`
        .execute(db)
        .catch(() => {});
    }, 8000);
    this.timer.unref();
    return result;
  }

  // The plan contains only bounded, server-selected export calls. No provider
  // conversation, unrelated tools, approval actions or client-supplied replay.
  async prepare(steps: Step[], model: string, label: string) {
    if (!steps.length) return;
    if (steps.length > 32) throw Error('Too many export steps.');
    for (const step of steps) {
      if (step.name === 'file_to_html') step.uploads = await this.uploadIds();
      if (step.name === 'xlsx_gen') {
        const args = JSON.parse(step.raw);
        if (args.browserEvidenceIds) {
          // Browser observation IDs are request-local. Save only the authorized
          // worksheet values, never browser sessions or screenshots.
          const {evidenceSheets} = await import('../../browser/evidence');
          const {getRequestContext} = await import('../../request-context');
          const sheets = evidenceSheets(args.browserEvidenceIds, getRequestContext().browserEvidence);
          delete args.browserEvidenceIds;
          step.raw = JSON.stringify({...args, sheets:[...(args.sheets ?? []),...sheets]});
        }
      }
    }
    if (!this.state) {
      await this.claim({ model, kind: 'artifact', title: label, outline: '', total: 1, steps });
    } else {
      if (this.state.kind !== 'artifact' || this.state.model !== model)
        throw Error('Export context changed.');
      const next = [...this.state.steps.filter(s => !s.failed), ...steps];
      if (next.length > 32) throw Error('Too many export steps.');
      await this.saveSteps(next);
    }
  }

  private async uploadIds() {
    const { getThreadUploads } = await import('../../db/compat/threads');
    return (await getThreadUploads(this.id.threadId)).map(u => u.id).sort((a,b)=>a-b);
  }

  private async saveSteps(steps: Step[], tx?: Kysely<DB>) {
    const result = await sql`UPDATE html_checkpoints
      SET steps=${JSON.stringify(steps)}::jsonb, expires_at=now()+interval '24 hours'
      WHERE ${this.guard()} AND kind='artifact' RETURNING message_id`.execute(tx ?? await getReadyDb());
    if (!result.rows.length) throw Error('Export lease lost. Reload this chat.');
    this.state!.steps = steps;
  }

  // The tool loop serializes export calls. A file or revision cannot commit
  // without recording its identity under the same lease in the same transaction.
  async mark(index: number, patch: Partial<Step>, tx?: Kysely<DB>) {
    const steps = this.state!.steps.slice();
    const step = steps[index];
    if (!step || step.result || (tx && (step.output || step.site))) throw Error('Duplicate export receipt.');
    steps[index] = { ...step, ...patch };
    await this.saveSteps(steps, tx);
  }

  private async finishArtifacts(tx: Kysely<DB>, messageId: string, outputs: number[]) {
    const deleted = await sql<{steps:Step[]}>`DELETE FROM html_checkpoints
      WHERE ${this.guard()} AND kind='artifact' RETURNING steps`.execute(tx);
    const steps = deleted.rows[0]?.steps;
    if (!steps) throw Error('Export lease lost.');
    for (const step of steps) {
      if (!step.output && !step.site && !step.result && !step.failed)
        throw Error('An unfinished export still needs recovery.');
      if (step.output) {
        if (!outputs.includes(step.output)) throw Error('Export receipt missing.');
        await tx.updateTable('thread_outputs').set({message_id: messageId})
          .where('id','=',step.output).where('thread_id','=',this.id.threadId)
          .where('message_id','is',null).returning('id').executeTakeFirstOrThrow();
      }
    }
  }

  async execute(index:number, name:string, raw:string, generate:()=>Promise<string>) {
    const step = this.state!.steps[index];
    if (!step || step.name !== name || step.failed) throw Error('Export plan changed.');
    if (step.output) {
      const { restoreFile } = await import('../../artifact-recovery');
      return restoreFile(this.id.threadId,step);
    }
    if (step.site) {
      const {getSiteProject} = await import('../../db/compat/site-projects');
      const current = await getSiteProject(step.site.id,this.id.owner);
      if (current.deleting || current.version !== step.site.version ||
          current.draft_revision !== step.site.revision) throw Error('The draft changed. Reopen Websites.');
      if ((await import('../../projects/context')).enabled()) {
        const {siteContext,allowedSites}=await import('../../projects/site-context');
        const context=await siteContext(await getReadyDb(),this.id.owner,this.id.threadId);
        if (!(await allowedSites(context)).has(current.id)) throw Error('Draft access changed.');
      }
      return JSON.stringify({project:current});
    }
    if (step.result) return step.result;
    // Record the complete deck after any targeted slide repair.
    if (step.uploads && JSON.stringify(step.uploads) !== JSON.stringify(await this.uploadIds()))
      throw Error('The conversion source changed. Request a fresh export.');
    if (name === 'pptx_gen' && raw !== step.raw) await this.mark(index,{raw});
    await getRequestContext().generation?.check();
    if (name === 'image_gen') {
      if (step.imageStarted) {
        await this.mark(index,{failed:true});
        return JSON.stringify({success:false,error:{code:'IMAGE_SAVE_UNCONFIRMED',message:'Previous image request unconfirmed.'}});
      }
      await this.mark(index,{imageStarted:true});
    }
    const result = await generate();
    await getRequestContext().generation?.check();
    const parsed = JSON.parse(result);
    const registered = this.state!.steps[index];
    if (registered.site) return result;
    if (parsed.success && (registered.output || parsed.diagramHint || parsed.visualizationHint)) {
      await this.mark(index,{result});
    } else if (!registered.output && parsed.errorCode !== 'MEMORY_LIMIT') {
      await this.mark(index,{failed:true});
    }
    return result;
  }

  async append(chapter: BookChapter, index: number) {
    await getRequestContext().generation?.check();
    const row = await sql`UPDATE html_checkpoints
      SET chapters=chapters || ${JSON.stringify([chapter])}::jsonb, expires_at=now()+interval '24 hours'
      WHERE ${this.guard()} AND output_id IS NULL AND jsonb_array_length(chapters)=${index}
      RETURNING message_id`.execute(await getReadyDb());
    if (!row.rows.length) throw Error('Document checkpoint lost. Reload to resume.');
    this.state!.chapters.push(chapter);
  }

  async register(tx: Kysely<DB>, output: number) {
    const row = await sql`UPDATE html_checkpoints SET output_id=${output}
      WHERE ${this.guard()} AND output_id IS NULL AND jsonb_array_length(chapters)=total
      RETURNING message_id`.execute(tx);
    if (!row.rows.length) throw Error('Document already registered or lease lost.');
  }

  // Match the saved receipt to the assistant message in one transaction.
  // A dead worker must never complete the lease of its replacement.
  async finish(tx: Kysely<DB>, messageId: string, outputs: number[]) {
    if (this.state?.kind === 'artifact') return this.finishArtifacts(tx,messageId,outputs);
    const result = await sql<{ output_id: number }>`DELETE FROM html_checkpoints
      WHERE ${this.guard()} AND output_id IS NOT NULL RETURNING output_id`.execute(tx);
    const output = result.rows[0]?.output_id;
    if (!output || !outputs.includes(output)) throw Error('Cannot confirm the saved HTML attachment.');
    await tx
      .updateTable('thread_outputs')
      .set({ message_id: messageId })
      .where('id', '=', output)
      .where('thread_id', '=', this.id.threadId)
      .returning('id')
      .executeTakeFirstOrThrow();
  }

  async close() {
    clearInterval(this.timer);
    if (!this.state) return;
    const db = await getReadyDb();
    await sql`UPDATE html_checkpoints SET lease=NULL,lease_until=NULL
      WHERE message_id=${this.id.messageId} AND lease=${this.token}::uuid`.execute(db);
  }
}
