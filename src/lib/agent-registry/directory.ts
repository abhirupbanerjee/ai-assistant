import { mediaTools } from './permissions';
import { sql, type Kysely } from 'kysely';
import { createHash } from 'node:crypto';
import type { DB } from '../db/db-types';
import { activeOrganization } from '../active-membership';
import { runWithContextAsync } from '../request-context';
import { filterAvailableCredentials } from '../llm-fallback';
import { getChatModels } from '../chat-models';
import { projectDefaults } from '../db/compat/threads';
import { userHasCategoryAccess } from '../db/compat/direct-share';
import { getEffectiveKillSwitch, isRoleAllowedForceSwarm, type SwarmRole } from '../db/compat/swarm-control';
import {
  effectiveTeamBudget,
  MAX_REVISIONS,
  agentDisplayName,
  type Option,
  type Selection,
  type Surface,
} from './catalogue';

export type Store = Kysely<DB>;
export type Scope = { user: number; surface: Surface; thread?: string; category?: number };
export class RegistryError extends Error {
  constructor(message:string, readonly reason?: 'access_changed'|'selection_changed'|'cancelled'|'disconnected') {
    super(message);
  }
}
export const deny = (message = 'Agent or team unavailable. Check access or refresh your selection.') =>
  new RegistryError(message, 'access_changed');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
export type Member = {
  auto_fallback: boolean;
  id: string;
  name: string;
  role_family: string;
  category_id: number | null;
  model_id: string | null;
  description: string;
  surfaces: Surface[];
  max_tokens: number;
  output_tokens: number | null;
  enabled: boolean;
  version: string;
  tools: string[];
};
export type Team = {
  id: string;
  name: string;
  members: string[];
  version: number;
  surfaces: Surface[];
  pilot: boolean;
  published: boolean;
  max_revisions: number;
  max_run_tokens: number;
  initial_calls: number;
  revision_calls: number;
};
export async function inventory(db: Store) {
  const [agents, teams, routing] = await Promise.all([
    sql<Member>`SELECT a.id,a.name,a.role_family,a.category_id,a.model_id,a.enabled, a.tool_allowlist tools,
 coalesce(w.auto_fallback,true) auto_fallback,coalesce(w.description,'Complete the assigned task within your configured role.') description,
 coalesce(w.surfaces,ARRAY['chat']) surfaces,coalesce(w.max_tokens,64000) max_tokens,w.output_tokens,
 concat((SELECT max(version) FROM agent_versions WHERE agent_id=a.id),'.',coalesce(w.revision,0)) AS version
 FROM agent a LEFT JOIN agent_workspace_assignments w ON a.id=w.agent_id ORDER BY a.role_family,a.name`.execute(
      db,
    ),
    sql<Team>`SELECT t.*,v.surfaces,v.members,v.max_revisions,v.max_run_tokens,v.initial_calls,v.revision_calls FROM agent_teams t JOIN agent_team_versions v ON v.team_id=t.id AND v.version=t.version ORDER BY t.name`.execute(
      db,
    ),
    sql<{ key: string; keywords: string }>`SELECT * FROM agent_routing_rules`.execute(db),
  ]);
  const rules: Record<string, string> = Object.fromEntries(routing.rows.map((r) => [r.key, r.keywords]));
  return {
    agents: agents.rows.map((a) => ({ ...a, tools: Array.isArray(a.tools) ? a.tools : [] })),
    teams: teams.rows,
    rules,
  };
}
export function enabled(surface: Surface) {
  return (
    (surface !== 'champ' || process.env.AGENT_REGISTRY_CHAMP === 'true') &&
    process.env.AGENT_REGISTRY_ENABLED !== 'false' &&
    process.env['AGENT_REGISTRY_' + surface.toUpperCase()] !== 'false'
  );
}
export function displayName(a: Member) {
  return agentDisplayName(a);
}
export const readTools = ['kb_search', 'kb_read', 'kb_summary', 'web_search', 'web_extract'];
export function tierAllowed(tier: string | undefined | null, role: string) {
  return (
    tier === 'swarm_full' || (tier === 'swarm_limited' && ['executor', 'researcher', 'presenter'].includes(role))
  );
}
export async function directory(db: Store, scope: Scope) {
  const { user, thread, surface } = scope;
  const org = await activeOrganization(db, user);
  const principal = await db
    .selectFrom('users')
    .select(['role', 'email'])
    .where('id', '=', user)
    .executeTakeFirst();
  if (!principal || !enabled(surface)) throw deny();
  if (
    org != null &&
    !(await sql`SELECT 1 FROM organizations WHERE id=${org} AND status='active'`.execute(db)).rows.length
  )
    throw deny();
  const role = principal.role as SwarmRole;
  const admin = role === 'admin' || role === 'super_admin';
  let category = scope.category;
  let categories: number[] = [];
  if (thread) {
    const {
      rows: [t],
    } = await sql<{
      categories: number[];
    }>`SELECT ARRAY(SELECT category_id FROM thread_categories WHERE thread_id=t.id ORDER BY category_id) categories
 FROM threads t WHERE t.id=${thread} AND t.thread_kind='owned' AND t.user_id=${user}
 AND (t.organization_id IS NULL OR t.organization_id=${org}::int)
 AND NOT EXISTS(SELECT FROM project_chats x JOIN private_projects p ON p.id=x.project WHERE x.thread=t.id
 AND (p.owner<>${user} OR p.org IS DISTINCT FROM ${org}::int OR ${process.env.PRIVATE_PROJECTS_ENABLED === 'false'}))
 AND NOT EXISTS(SELECT FROM thread_source_policies p WHERE p.thread_id=t.id AND p.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')`.execute(
      db,
    );
    if (!t || (category != null && !t.categories.includes(category))) throw deny();
    categories = t.categories;
    category ??= categories[0];
  } else if (category != null) categories = [category];
  let denied = new Set<string>();
  if (categories.length) {
    if (!categories.every(Number.isSafeInteger) || !(await userHasCategoryAccess(user, role, categories)))
      throw deny();
    const rows =
      await sql`SELECT id FROM categories WHERE id=ANY(${categories}::int[]) AND (organization_id IS NULL OR organization_id=${org}::int)`.execute(
        db,
      );
    if (rows.rows.length !== categories.length) throw deny();
    denied = new Set(
      (
        await sql<{
          tool_name: string;
        }>`SELECT tool_name FROM category_tool_configs WHERE category_id=ANY(${categories}::int[]) AND is_enabled=0`.execute(
          db,
        )
      ).rows.map((r) => r.tool_name),
    );
  }
  const [{ agents, teams, rules }, routed, switchState, permitted] = await Promise.all([
    inventory(db),
    getChatModels(),
    getEffectiveKillSwitch(category ?? null),
    isRoleAllowedForceSwarm(role),
  ]);
  const models = await runWithContextAsync({ organizationId: org ?? undefined }, () =>
    filterAvailableCredentials(routed),
  );
  const inherited = thread && surface === 'chat' ? (await projectDefaults(thread))?.model : null;
  const available = agents
    .filter(
      (a) =>
        a.enabled &&
        a.surfaces.includes(surface) &&
        (a.category_id === null || a.category_id === category) &&
        !denied.has('agent__' + a.id),
    )
    .map((a) => {
      const primary = a.model_id || inherited || routed.find((m) => m.isDefault)?.id;
      const configured = a.tools.filter((n) => !denied.has(n));
      const inheritedReads = surface === 'chat' && categories.length
        ? readTools.filter(n => !denied.has(n)) : [];
      const tools = [...new Set([...configured, ...inheritedReads])];
      const needsTools = surface === 'chat' &&
        (categories.length > 0 || tools.some(n => readTools.includes(n)) || mediaTools(a.id, tools).length > 0);
      const candidates = models.filter(
        (m) =>
          (m.id === primary || a.auto_fallback || !primary || primary === 'auto') &&
          (!needsTools || m.toolCapable),
      );
      const model = candidates.find((m) => m.id === primary)?.id ?? (candidates.length ? 'auto' : '');
      return { ...a, name: displayName(a), primary, model, candidates, tools };
    })
    .filter((a) => a.model);
  const options: Option[] = available.map((a) => ({
    kind: 'agent',
    id: a.id,
    name: a.name,
    version: a.version + '.' + hash(a.primary ?? 'auto'),
    description: a.description,
    steps: [a.name],
    members: [a.id],
    maxTokens: a.max_tokens,
    models: [a.model],
  }));
  if (process.env.AGENT_REGISTRY_TEAMS !== 'false' && switchState.swarmEnabled && permitted) {
    for (const t of teams) {
      if (!t.published || (t.pilot && !admin) || !t.surfaces.includes(surface)) continue;
      const steps = t.members.flatMap((id) => available.filter((a) => a.id === id));
      if (
        steps.length !== t.members.length ||
        steps.some((a) => !a.candidates.some((m) => tierAllowed(m.capabilityTier, a.role_family)))
      )
        continue;
      const names = steps.map((a) => a.name);
      options.push({
        kind: 'team',
        id: t.id,
        name: t.name,
        version: t.version + '.' + hash(steps.map((a) => [a.id, a.version, a.primary])),
        description: names.join(' → '),
        steps: names,
        members: t.members,
        maxTokens: effectiveTeamBudget(t.max_run_tokens, steps),
        maxRevisions: Math.min(MAX_REVISIONS, t.max_revisions),
        initialCalls: t.initial_calls,
        revisionCalls: t.revision_calls,
        models: steps.map((a) =>
          a.candidates.some((m) => m.id === a.model && tierAllowed(m.capabilityTier, a.role_family))
            ? a.model
            : 'auto',
        ),
      });
    }
  }
  return {
    org,
    categories, denied, category,
    admin,
    available,
    options,
    rules:
      process.env.AGENT_REGISTRY_SUGGESTIONS !== 'true'
        ? {}
        : Object.fromEntries(options.map((o) => [o.kind + ':' + o.id, rules[o.kind + ':' + o.id] ?? ''])),
  };
}
export async function resolveSelection(db: Store, scope: Scope, selection: Selection) {
  const directoryResult = await directory(db, scope);
  const option = directoryResult.options.find(
    (o) => o.kind === selection.kind && o.id === selection.id && o.version === selection.version,
  );
  if (!option && directoryResult.options.some(o => o.kind === selection.kind && o.id === selection.id))
    throw new RegistryError('This selection changed. Refresh and choose again.', 'selection_changed');
  if (!option) throw deny('This selection changed or is no longer eligible. Refresh and choose again.');
  return { ...directoryResult, option };
}
