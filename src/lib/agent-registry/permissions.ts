import { sql } from 'kysely';
import type { Store } from './directory';
import type { EndpointMapping } from '@/types/function-api';

// POST is the internal connector transport for both reads and writes. Only
// reviewed operations at their canonical destinations are eligible. A name,
// HTTP verb or model-supplied readOnly hint is never sufficient on its own.
const reads = new Map<string, string>();
for (const [base, operations] of [
  ['http://github-connector:8091', [
    'github_list_repos', 'github_get_user', 'github_list_orgs', 'github_get_repo',
    'github_get_readme', 'github_list_releases', 'github_search_repos', 'github_search_code',
    'github_get_file', 'github_list_dir', 'github_list_commits', 'github_list_branches',
    'github_list_issues', 'github_get_issue', 'github_list_prs', 'github_get_pr',
  ]],
  ['http://drive-connector:8090', [
    'drive_get_user', 'drive_list_files', 'drive_get_file', 'drive_list_folders',
    'sheets_get_values', 'sheets_batch_get_values', 'sheets_get_spreadsheet',
    'docs_get', 'docs_export', 'slides_get_presentation', 'slides_export',
    'ms_get_user', 'ms_drive_list_files', 'ms_drive_get_file', 'ms_drive_download_file',
    'ms_drive_list_folders', 'ms_excel_get_range', 'ms_teams_list_teams', 'ms_teams_list_channels',
    'ms_teams_get_messages', 'ms_outlook_list_messages', 'ms_outlook_get_calendar',
    'ms_sharepoint_search', 'ms_sharepoint_list_lists',
  ]],
  ['http://notion-connector:8092', [
    'notion_search', 'notion_get_page', 'notion_get_block_children', 'notion_get_database',
    'notion_query_database', 'notion_get_user', 'notion_list_users',
  ]],
] as const) for (const name of operations) reads.set(name, base);

const github = new Map([
  ['get_repo_contents', 'contents/{path}'], ['get_file_content', 'contents/{path}'],
  ['list_issues', 'issues'], ['list_pull_requests', 'pulls'],
  ['list_commits', 'commits'], ['get_commit', 'commits/{ref}'],
]);

export function approvedRead(name: string, base: string, endpoint?: Pick<EndpointMapping, 'method' | 'path'>) {
  if (!endpoint) return false;
  if (endpoint.method === 'POST') return reads.get(name) === base && endpoint.path === '/' + name;
  return endpoint.method === 'GET' && base === 'https://api.github.com' && github.has(name) &&
    endpoint.path === '/repos/{owner}/{repo}/' + github.get(name);
}

export async function categoryReads(db: Store, ids: number[], denied: Set<string>) {
  const bindings = new Map<string, string>();
  if (!ids.length || denied.has('function_api')) return bindings;
  const { rows } = await sql<{
    id: string; base_url: string; endpoints: Record<string, EndpointMapping>; names: string[];
  }>`SELECT f.id, f.base_url, f.endpoint_mappings::jsonb endpoints,
      ARRAY(SELECT item->'function'->>'name' FROM jsonb_array_elements(f.tools_schema::jsonb) item) names
    FROM function_api_configs f WHERE f.is_enabled=1 AND f.status IN ('active','untested')
      AND EXISTS (SELECT FROM tool_configs WHERE tool_name='function_api' AND is_enabled=1)
      AND EXISTS (SELECT FROM function_api_categories WHERE api_id=f.id AND category_id=ANY(${ids}::int[]))`.execute(db);
  const seen = new Set<string>();
  for (const row of rows) {
    for (const name of new Set([...Object.keys(row.endpoints), ...row.names])) {
      // Discovery and dispatch must agree even when categories have overlapping names.
      if (seen.has(name)) bindings.delete(name);
      else if (!denied.has(name) && row.names.includes(name) && approvedRead(name, row.base_url, row.endpoints[name]))
        bindings.set(name, row.id);
      seen.add(name);
    }
  }
  return bindings;
}

export const mediaRoles = new Map([
  ['tpl-pptx-executor', 'pptx_gen'],
  ['tpl-podcast-executor', 'podcast_gen'],
  ['tpl-infographic-executor', 'image_gen'],
]);

export function mediaTools(id: string, configured: string[]) {
  const role = mediaRoles.get(id);
  if (role) return configured.includes(role) ? [role] : [];
  // Custom agents may be assigned these authoring tools in the registry.
  return id.startsWith('tpl-') ? [] : configured.filter(name => [...mediaRoles.values()].includes(name));
}

// A raw GitHub commit includes every API URL, avatar, signature and full
// patches. Four such responses can exhaust a step before it writes a result.
export function commitEvidence(name: string, input: unknown): unknown {
  if (!['github_list_commits','list_commits','get_commit'].includes(name)) return input;
  const data = input && typeof input === 'object' && 'ok' in input && input.ok === true && 'data' in input
    ? input.data : input;
  function summary(value: unknown) {
    if (!value || typeof value !== 'object' || !('sha' in value) || !('commit' in value)) return value;
    const commit = value.commit as { message?: string; committer?: { date?: string } };
    return {sha:value.sha, date:commit?.committer?.date, message:commit?.message?.slice(0,240)};
  }
  if (Array.isArray(data)) return data.slice(0,100).map(summary);
  if (data && typeof data === 'object' && 'files' in data && Array.isArray(data.files)) {
    return {commit:summary(data), files:data.files.slice(0,100).map(({filename, status, additions, deletions}) =>
      ({filename,status,additions,deletions})), remainingFiles:Math.max(0,data.files.length-100),
      scope:'File summary only. Read individual files at the commit and parent revisions for details.',
      parents:'parents' in data && Array.isArray(data.parents) ? data.parents.map(parent=>parent.sha) : []};
  }
  return input;
}
