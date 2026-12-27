import type { StreamEvent, ToolExecutionState } from '@/types/stream';

// ============ Tool Action Messages ============

const TOOL_ACTION_MESSAGES: Record<string, string> = {
  web_search: 'Searching online',
  doc_gen: 'Generating document',
  chart_gen: 'Creating chart',
  image_gen: 'Generating image',
  diagram_gen: 'Generating diagram using Mermaid',
  data_source: 'Querying data source',
  translation: 'Translating content',
  load_testing: 'Running load test',
  security_scan: 'Running security scan',
  ssl_scan: 'Checking SSL/TLS',
  dns_scan: 'Scanning DNS records',
  cookie_audit: 'Auditing cookies',
  redirect_audit: 'Checking redirects',
  website_analysis: 'Analysing website',
  code_analysis: 'Analysing code',
  podcast_gen: 'Generating podcast',
  pptx_gen: 'Creating presentation',
  xlsx_gen: 'Generating spreadsheet',
  get_file_content: 'Reading file contents',
  get_repo_contents: 'Fetching repository',
  list_issues: 'Listing issues',
  list_pull_requests: 'Listing pull requests',
};

// The Operations panel renders toolsExecuted alongside the non-tool log.
// Keep a single row from start to finish, even when identical tools overlap.
export function updateToolExecutions(
  rows: ToolExecutionState[],
  event: Extract<StreamEvent, { type: 'tool_start' | 'tool_end' }>,
  now: number,
): ToolExecutionState[] {
  const index = rows.findIndex(row =>
    row.status === 'running' && row.name === event.name && row.callId === event.callId
  );
  if (event.type === 'tool_start') {
    if (event.callId && index !== -1) return rows;
    return [...rows, {
      name: event.name,
      callId: event.callId,
      displayName: event.displayName,
      action: TOOL_ACTION_MESSAGES[event.name],
      status: 'running',
      startTime: now,
    }];
  }
  // Older streams without IDs finish the oldest matching running call only.
  if (index === -1) return rows;
  return rows.map((row, i) => i !== index ? row : {
    ...row,
    status: event.success ? 'success' : 'error',
    ...(event.outcome ? { outcome: event.outcome } : {}),
    duration: event.duration,
    error: event.error,
  });
}
