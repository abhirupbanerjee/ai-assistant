import { sql } from 'kysely';
import { endpoint } from '@/lib/agent-registry/http';
import { asSelection } from '@/lib/agent-registry/catalogue';
import { scenarios } from '@/lib/agent-registry/scenarios';
import { deny, resolveSelection } from '@/lib/agent-registry/directory';
import { executeSelection } from '@/lib/agent-registry/execute';
import { runWithContextAsync } from '@/lib/request-context';
import { activeOrganization } from '@/lib/active-membership';

export const POST = endpoint(async (db, user, input) => {
  if (input.verdict) {
    const { verdict, runId } = input;
    const org = await activeOrganization(db, user);
    if (
      typeof runId !== 'string' ||
      typeof verdict !== 'string' ||
      !['direct', 'assisted', 'tie', 'reject'].includes(verdict)
    )
      throw deny();
    const result = await sql`UPDATE agent_evaluations e SET verdict=${verdict} FROM agent_runs r
    WHERE e.run_id=r.id AND r.id=${runId} AND r.user_id=${user} AND r.organization_id IS NOT DISTINCT FROM ${org}::int RETURNING e.run_id`.execute(
      db,
    );
    if (!result.rows.length) throw deny();
    return { saved: true };
  }
  const scope = { user, surface: 'chat' } as const;
  const selection = asSelection(input.selection);
  const { org, option } = await resolveSelection(db, scope, selection);
  const scenario = scenarios.find((s) => s.name === input.scenario);
  if (!scenario || typeof input.requestId !== 'string' || input.approved !== true) throw deny();
  const assisted = await executeSelection(db, {
    scope,
    selection,
    requestId: input.requestId,
    test: true,
    task: scenario.task,
    evidence: async () => scenario.evidence,
  });
  const {
    rows: [step],
  } = await sql<{
    model: string;
  }>`SELECT model FROM agent_run_steps WHERE run_id=${assisted.runId} AND step=1`.execute(db);
  if (!step) throw deny();
  const current = await resolveSelection(db, scope, selection);
  if (
    org !== current.org ||
    !current.available.find((a) => a.id === option.members[0])?.candidates.some((m) => m.id === step.model)
  )
    throw deny();
  const { createInternalCompletion } = await import('@/lib/llm-client');
  const start = Date.now();
  let tokens: number | null = null;
  const direct = await runWithContextAsync({ organizationId: org ?? undefined }, () =>
    createInternalCompletion({
      messages: [{ role: 'user', content: scenario.evidence + '\n' + scenario.task }],
      model: step.model,
      maxTokens: 4096,
      evaluation: { user, runId: assisted.runId },
      onUsage: (u) => {
        tokens = u.inputTokens + u.outputTokens;
      },
    }),
  );
  const ms = Date.now() - start;
  await sql`INSERT INTO agent_evaluations(run_id,scenario,direct_model,direct_ms,direct_tokens)
  VALUES(${assisted.runId},${scenario.name},${step.model},${ms},${tokens})`.execute(db);
  return { ...assisted, direct, ms, tokens, model: step.model };
}, true);
