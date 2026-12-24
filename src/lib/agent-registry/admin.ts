import { sql } from 'kysely';
import { activeOrganization } from '../active-membership';
import { getChatModels } from '../chat-models';
import { capabilityPairs, classify } from './capabilities';
import { directory, inventory, displayName, deny, enabled, type Store } from './directory';
import {
  DEFAULT_TEAM_TOKENS,
  DEFAULT_INITIAL_CALLS,
  DEFAULT_REVISION_CALLS,
  MAX_INITIAL_CALLS,
  MAX_REVISION_CALLS,
  validInitialCalls,
  validRevisionCalls,
  MAX_REVISIONS,
  TEAM_TOKEN_RANGE,
  validTeamBudget,
  surfaces,
  type Surface,
} from './catalogue';
import { getModelTokenLimits } from '../db/compat/config';
import { MAX_OUTPUT, PROPOSAL_OUTPUT, proposalMembers } from './output';
import { endpoint } from './http';

type Input = Record<string, unknown>;
function label(value: unknown, max = 120, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    throw deny('Invalid or missing field.');
  return value.trim();
}
export async function configure(db: Store, user: number, data: Input) {
  const id = label(data.id, 57);
  const list = data.surfaces;
  const keywords = label(data.keywords, 500, false);
  if (
    !/^[a-z0-9_-]+$/i.test(id) ||
    !Array.isArray(list) ||
    !list.every((s) => surfaces.includes(s)) ||
    new Set(list).size !== list.length
  )
    throw deny('Invalid ID or workspaces.');
  const workspaces = list as Surface[];
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(72824,18)`.execute(tx);
    if (data.kind === 'agent') await sql`SELECT id FROM agent WHERE id=${id} FOR UPDATE`.execute(tx);
    const { agents, teams } = await inventory(tx);
    if (data.kind === 'agent') {
      const a = agents.find((x) => x.id === id);
      const maxTokens = Number(data.maxTokens);
      const output = data.outputTokens === undefined ? (a?.output_tokens ?? null) : data.outputTokens;
      if (
        output !== null &&
        (typeof output !== 'number' || !Number.isSafeInteger(output) || output < 1 || output > MAX_OUTPUT)
      )
        throw deny('Enter a whole number between 1 and 250,000 for output per call.');
      if (
        typeof data.autoFallback !== 'boolean' ||
        !a ||
        data.version !== a.version ||
        !Number.isSafeInteger(maxTokens) ||
        maxTokens < 1000 ||
        maxTokens > 500000
      )
        throw deny('Refresh the agent and check the token limit.');
      if (data.modelId !== undefined && data.modelId !== a.model_id) {
        const modelId = data.modelId === null ? null : label(data.modelId, 250);
        if (
          modelId &&
          !(
            (await getChatModels()).some((m) => m.id === modelId) &&
            (await sql`SELECT id FROM enabled_models WHERE id=${modelId}`.execute(tx)).rows.length
          )
        )
          throw deny('Select an active primary model.');
        await sql`UPDATE agent SET model_id=${modelId},updated_at=now() WHERE id=${id}`.execute(tx);
      }
      await sql`INSERT INTO agent_workspace_assignments(agent_id,surfaces,description,max_tokens,output_tokens,auto_fallback)
     VALUES(${id},${workspaces}::text[],${label(data.description, 1000)},${maxTokens},${output},${data.autoFallback})
     ON CONFLICT(agent_id) DO UPDATE SET surfaces=EXCLUDED.surfaces,description=EXCLUDED.description,
     auto_fallback=EXCLUDED.auto_fallback,output_tokens=EXCLUDED.output_tokens,max_tokens=EXCLUDED.max_tokens,revision=agent_workspace_assignments.revision+1`.execute(
        tx,
      );
    } else if (data.kind === 'team') {
      const name = label(data.name);
      const existing = teams.find((t) => t.id === id);
      const members = data.members;
      const initialCalls =
        data.initialCalls === undefined
          ? (existing?.initial_calls ?? DEFAULT_INITIAL_CALLS)
          : data.initialCalls;
      const revisionCalls =
        data.revisionCalls === undefined
          ? (existing?.revision_calls ?? DEFAULT_REVISION_CALLS)
          : data.revisionCalls;
      if (!validInitialCalls(initialCalls)) throw deny(`Choose 1 to ${MAX_INITIAL_CALLS} initial calls.`);
      if (!validRevisionCalls(revisionCalls))
        throw deny(`Choose 0 to ${MAX_REVISION_CALLS} additional calls per revision.`);
      const revisions =
        data.maxRevisions === undefined ? (existing?.max_revisions ?? MAX_REVISIONS) : data.maxRevisions;
      const tokens =
        data.runTokens === undefined ? (existing?.max_run_tokens ?? DEFAULT_TEAM_TOKENS) : data.runTokens;
      if (
        typeof revisions !== 'number' ||
        !Number.isSafeInteger(revisions) ||
        revisions < 0 ||
        revisions > MAX_REVISIONS
      )
        throw deny('Choose 0, 1 or 2 revisions.');
      if (!validTeamBudget(tokens)) throw deny(`Choose a team budget of ${TEAM_TOKEN_RANGE} whole tokens.`);
      if (
        typeof data.published !== 'boolean' ||
        (existing?.version ?? 0) !== data.version ||
        !workspaces.length ||
        !Array.isArray(members) ||
        members.length < 2 ||
        members.length > 4 ||
        new Set(members).size !== members.length ||
        !members.every((s) => typeof s === 'string')
      )
        throw deny('Refresh and choose two to four distinct steps.');
      if (
        data.published &&
        !members.every((s) =>
          agents.some((a) => a.id === s && a.enabled && workspaces.every((w) => a.surfaces.includes(w))),
        )
      )
        throw deny('Every step must be enabled for the selected workspaces.');
      const version = (existing?.version ?? 0) + 1;
      await sql`INSERT INTO agent_teams(id,name,version,published) VALUES(${id},${name},${version},${data.published})
    ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,version=EXCLUDED.version,published=EXCLUDED.published`.execute(
        tx,
      );
      await sql`INSERT INTO agent_team_versions(team_id,version,name,members,surfaces,author,max_revisions,max_run_tokens,initial_calls,revision_calls)
    VALUES(${id},${version},${name},${members}::text[],${workspaces}::text[],${user},${revisions},${tokens},${initialCalls},${revisionCalls})`.execute(
        tx,
      );
    } else throw deny();
    await sql`INSERT INTO agent_routing_rules VALUES(${data.kind + ':' + id},${keywords})
   ON CONFLICT(key) DO UPDATE SET keywords=EXCLUDED.keywords`.execute(tx);
    if (data.kind === 'agent') {
      await recordAssignment(tx, id, user);
    }
    return { saved: true };
  });
}
// Opt-in after deployment. One transaction avoids partially reconfiguring a shared team.
export async function applyProposalOutput(db: Store, user: number, versions: unknown) {
  if (!Array.isArray(versions) || versions.length !== proposalMembers.length) throw deny();
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(72824,18)`.execute(tx);
    await sql`SELECT id FROM agent WHERE id=ANY(${proposalMembers}::text[]) ORDER BY id FOR UPDATE`.execute(
      tx,
    );
    const { agents, teams } = await inventory(tx);
    const proposal = teams.find((t) => t.id === 'proposal');
    if (!proposal || proposal.members.join() !== proposalMembers.join())
      throw deny('The team has been customized.');
    for (const [index, id] of proposalMembers.entries()) {
      const agent = agents.find((a) => a.id === id);
      if (!agent || agent.version !== versions[index] || agent.max_tokens < PROPOSAL_OUTPUT * 2)
        throw deny('Refresh the team and check each step budget.');
      if (agent.output_tokens === PROPOSAL_OUTPUT) continue;
      const updated = await sql`UPDATE agent_workspace_assignments SET output_tokens=${PROPOSAL_OUTPUT},
        revision=revision+1 WHERE agent_id=${id} RETURNING revision`.execute(tx);
      if (!updated.rows.length) throw deny();
      await recordAssignment(tx, id, user);
    }
    return { saved: true };
  });
}

async function recordAssignment(db: Store, id: string, user: number) {
  await sql`INSERT INTO agent_assignment_versions(agent_id,revision,settings)
    SELECT w.agent_id,w.revision,to_jsonb(w)||jsonb_build_object('keywords',r.keywords,'author',${user}::int)
    FROM agent_workspace_assignments w LEFT JOIN agent_routing_rules r ON r.key='agent:'||w.agent_id
    WHERE w.agent_id=${id}`.execute(db);
}

export const management = endpoint(async (db, user, data, req) => {
  if (req.method !== 'GET') {
    if (data.kind === 'proposal-output') return applyProposalOutput(db, user, data.versions);
    if (data.kind === 'capabilities') return classify(db, user, data.changes);
    return configure(db, user, data);
  }
  const [{ agents, teams, rules }, models, pairs, actor, overrides] = await Promise.all([
    inventory(db),
    getChatModels(),
    capabilityPairs(db),
    db.selectFrom('users').select('role').where('id', '=', user).executeTakeFirst(),
    getModelTokenLimits(),
  ]);
  return {
    canClassify: actor?.role === 'super_admin',
    teamsEnabled:
      process.env.AGENT_REGISTRY_ENABLED !== 'false' && process.env.AGENT_REGISTRY_TEAMS !== 'false',
    champEnabled: enabled('champ'),
    models: models.map((m) => ({
      ...pairs.get(m.id),
      id: m.id,
      name: m.displayName,
      tier: m.capabilityTier,
      tools: m.toolCapable,
      isDefault: m.isDefault,
      maxOutput: m.maxOutputTokens,
      maxInput: m.maxInputTokens,
      override: overrides[m.id],
    })),
    agents: agents.map((a) => {
      const model = a.model_id ? models.find((m) => m.id === a.model_id) : models.find((m) => m.isDefault);
      return {
        ...a,
        name: displayName(a),
        model: model?.id,
        tier: model?.capabilityTier,
        modelSource:
          model && model.id === a.model_id
            ? 'Bound'
            : a.model_id
              ? a.auto_fallback
                ? 'Binding unavailable · Auto'
                : 'Unavailable'
              : 'Project or default',
      };
    }),
    teams,
    rules,
  };
}, true);
export async function history(db: Store, user: number, runId?: string, thread?: string) {
  const org = await activeOrganization(db, user);
  const own = runId || thread;
  const scope = sql`r.organization_id IS NOT DISTINCT FROM ${org}::int
   ${own ? sql`AND r.user_id=${user}` : sql`AND r.created_at>now()-interval '30 days'`}
   ${thread ? sql`AND r.thread_id=${thread}` : sql``}
   ${runId ? sql`AND r.id=${runId}::uuid` : sql``}`;
  const { rows } = await sql`WITH usage AS (
 SELECT substring(metadata_json from '"registryRun" *: *"([0-9a-f-]{36})"') rid,
 substring(metadata_json from '"registryStep" *: *([0-9]+)') step,
 sum(total_tokens)::int tokens,sum(cost_usd)::float cost,bool_or(cost_incomplete IS DISTINCT FROM false) estimated,
 sum(cache_read_tokens) cached,sum(cache_write_tokens) written
 FROM token_usage_log WHERE metadata_json LIKE '%"registryRun"%' AND organization_id IS NOT DISTINCT FROM ${org}::int
 GROUP BY 1,2)
 SELECT e.scenario,e.verdict,e.direct_ms,e.direct_tokens,r.id,r.name,r.status,r.surface,r.created_at,r.selection,r.message_id,s.step,s.agent_id,s.version,s.primary_model,s.fallback_reason,s.model,s.status step_status,
 ${thread ? sql`EXISTS(SELECT 1 FROM agent_chat_findings f WHERE f.run_id=r.id AND f.step=s.step)` : sql`false`} has_finding,
 r.token_limit,r.revision_limit,s.member_position,s.revision,s.requested_action,s.budget_used,s.call_limit,s.prior_calls,s.model_calls,
 sum(s.budget_used) OVER(PARTITION BY r.id)::int AS run_used,
 s.requested_output,s.effective_output,s.failure_code,s.finish_reason,
 round(extract(epoch FROM s.finished_at-s.started_at)*1000)::int ms,coalesce(u.tokens,s.tokens) tokens,u.cost,u.estimated,u.cached,u.written
 FROM agent_runs r LEFT JOIN agent_evaluations e ON r.id=e.run_id LEFT JOIN agent_run_steps s ON s.run_id=r.id LEFT JOIN usage u ON u.rid=r.id::text AND u.step=s.step::text
 WHERE ${scope} ORDER BY r.created_at DESC,s.step LIMIT 1000`.execute(db);
  return rows;
}
export async function recentChats(db: Store, user: number) {
  const org = await activeOrganization(db, user);
  const { rows } = await sql`WITH recent AS (
 SELECT t.id,max(m.created_at) AS last_message FROM threads t JOIN messages m ON m.thread_id=t.id
 WHERE t.user_id=${user} AND t.organization_id IS NOT DISTINCT FROM ${org}::int AND t.thread_kind='owned' AND m.role='user'
 GROUP BY t.id ORDER BY last_message DESC,t.id LIMIT 10)
 SELECT c.last_message, c.last_message<(SELECT min(created_at) FROM agent_versions) AS legacy,
 count(r.id)::int AS runs,count(r.id) FILTER(WHERE r.status='completed')::int AS completed,
 count(r.id) FILTER(WHERE EXISTS (SELECT 1 FROM messages m WHERE m.thread_id=c.id AND m.role='assistant'
   AND m.metadata_json LIKE '%'||r.id::text||'%'))::int AS delivered,
 array_remove(array_agg(DISTINCT r.name),NULL) AS names
 FROM recent c LEFT JOIN agent_runs r ON r.thread_id=c.id AND r.user_id=${user} AND r.surface='chat'
 AND r.organization_id IS NOT DISTINCT FROM ${org}::int GROUP BY c.id,c.last_message ORDER BY c.last_message DESC,c.id`.execute(
    db,
  );
  return rows;
}
export const usage = endpoint(
  async (db, user) => ({ rows: await history(db, user), recent: await recentChats(db, user) }),
  true,
);
// Only disclose content to its current chat owner, on demand, after rechecking access.
export async function finding(db: Store, user: number, thread: string, run: string, step: number) {
  if (!Number.isSafeInteger(step) || step < 1 || !/^[0-9a-f-]{36}$/i.test(run)) throw deny();
  const { org, available } = await directory(db, { user, thread, surface: 'chat' });
  const result = await sql<{ reason: string; finding: string }>`
    SELECT f.reason,f.finding FROM agent_chat_findings f
    JOIN agent_runs r ON r.id=f.run_id AND r.message_id=f.message_id
    JOIN messages m ON m.id=f.message_id AND m.thread_id=r.thread_id
    JOIN agent_run_steps s ON s.run_id=f.run_id AND s.step=f.step
    WHERE r.user_id=${user} AND r.thread_id=${thread} AND r.surface='chat'
      AND r.organization_id IS NOT DISTINCT FROM ${org}::int
      AND f.run_id=${run}::uuid AND f.step=${step} AND s.agent_id=ANY(${available.map((a) => a.id)}::text[])
  `.execute(db);
  if (!result.rows[0]) throw deny();
  return result.rows[0];
}

export const receipt = endpoint(async (db, user, input, req) => {
  const id = req.nextUrl.pathname.split('/').at(-1);
  const thread = typeof input.threadId === 'string' ? input.threadId : undefined;
  if (!id || (id === 'runs' && !thread)) throw deny();
  if (thread && id !== 'runs' && input.step !== undefined)
    return finding(db, user, thread, id, Number(input.step));
  const rows = await history(db, user, id === 'runs' ? undefined : id, thread);
  if (id !== 'runs' && !rows.length) throw deny();
  return { rows };
});
