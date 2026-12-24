import { sql } from 'kysely';
import { activeOrganization } from '../active-membership';
import { getChatModels } from '../chat-models';
import { capabilityPairs, classify } from './capabilities';
import { inventory, displayName, deny, enabled, type Store } from './directory';
import { surfaces, type Surface } from './catalogue';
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
      await sql`INSERT INTO agent_workspace_assignments(agent_id,surfaces,description,max_tokens,auto_fallback)
     VALUES(${id},${workspaces}::text[],${label(data.description, 1000)},${maxTokens},${data.autoFallback})
     ON CONFLICT(agent_id) DO UPDATE SET surfaces=EXCLUDED.surfaces,description=EXCLUDED.description,
     auto_fallback=EXCLUDED.auto_fallback,max_tokens=EXCLUDED.max_tokens,revision=agent_workspace_assignments.revision+1`.execute(
        tx,
      );
    } else if (data.kind === 'team') {
      const name = label(data.name);
      const existing = teams.find((t) => t.id === id);
      const members = data.members;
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
      await sql`INSERT INTO agent_team_versions(team_id,version,name,members,surfaces,author)
    VALUES(${id},${version},${name},${members}::text[],${workspaces}::text[],${user})`.execute(tx);
    } else throw deny();
    await sql`INSERT INTO agent_routing_rules VALUES(${data.kind + ':' + id},${keywords})
   ON CONFLICT(key) DO UPDATE SET keywords=EXCLUDED.keywords`.execute(tx);
    if (data.kind === 'agent') {
      await sql`INSERT INTO agent_assignment_versions(agent_id,revision,settings)
       SELECT agent_id,revision,to_jsonb(w)||jsonb_build_object('keywords',${keywords}::text,'author',${user}::int)
       FROM agent_workspace_assignments w WHERE agent_id=${id}`.execute(tx);
    }
    return { saved: true };
  });
}
export const management = endpoint(async (db, user, data, req) => {
  if (req.method !== 'GET') {
    if (data.kind === 'capabilities') return classify(db, user, data.changes);
    return configure(db, user, data);
  }
  const [{ agents, teams, rules }, models, pairs, actor] = await Promise.all([
    inventory(db),
    getChatModels(),
    capabilityPairs(db),
    db.selectFrom('users').select('role').where('id', '=', user).executeTakeFirst(),
  ]);
  return {
    canClassify: actor?.role === 'super_admin',
    teamsEnabled: process.env.AGENT_REGISTRY_ENABLED !== 'false' && process.env.AGENT_REGISTRY_TEAMS !== 'false',
    champEnabled: enabled('champ'),
    models: models.map((m) => ({
      ...pairs.get(m.id),
      id: m.id,
      name: m.displayName,
      tier: m.capabilityTier,
      tools: m.toolCapable,
      isDefault: m.isDefault,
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
export const receipt = endpoint(async (db, user, input, req) => {
  const id = req.nextUrl.pathname.split('/').at(-1);
  const thread = typeof input.threadId === 'string' ? input.threadId : undefined;
  if (!id || (id === 'runs' && !thread)) throw deny();
  const rows = await history(db, user, id === 'runs' ? undefined : id, thread);
  if (id !== 'runs' && !rows.length) throw deny();
  return { rows };
});
