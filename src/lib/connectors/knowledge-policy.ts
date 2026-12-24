import { connectorDigest, HostedConnectorError, validateSourcePolicy } from './hosted-policy';
import type { ConnectorSource, KnowledgeBindingContract, ProviderBindingSelection, SourceEvidence, SourcePolicy } from '@/types/hosted-connectors';

/** Missing maps may use the legacy Notion alias; conflicting aliases never silently win. */
export function providerBindingsFromRequest(value: unknown, bindingId?: unknown): ProviderBindingSelection {
  if (bindingId != null && (typeof bindingId !== 'string' || !bindingId.trim() || bindingId !== bindingId.trim() || bindingId.length > 200)) {
    throw new HostedConnectorError('INVALID_PROVIDER_BINDINGS', 400);
  }
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) {
    throw new HostedConnectorError('INVALID_PROVIDER_BINDINGS', 400);
  }
  const result: ProviderBindingSelection = {};
  for (const [key, id] of Object.entries(value ?? {})) {
    if (!['notion', 'google_drive', 'onedrive'].includes(key) || typeof id !== 'string' ||
        !id.trim() || id !== id.trim() || id.length > 200) throw new HostedConnectorError('INVALID_PROVIDER_BINDINGS', 400);
    result[key as ConnectorSource] = id;
  }
  if (bindingId != null) {
    if (result.notion !== undefined && result.notion !== bindingId) throw new HostedConnectorError('INVALID_PROVIDER_BINDINGS', 400);
    result.notion = bindingId as string;
  }
  return result;
}
export function selectedProviderBindings(policy: SourcePolicy, value: unknown, bindingId?: unknown): ProviderBindingSelection {
  const bindings = providerBindingsFromRequest(value, bindingId);
  if (policy.mode === 'auto') return {};
  if (policy.sources.some(provider => !bindings[provider]) ||
      Object.keys(bindings).some(provider => !policy.sources.includes(provider as ConnectorSource))) {
    throw new HostedConnectorError('PROVIDER_BINDING_REQUIRED', 400);
  }
  return bindings;
}
/** Decode old rows without a backfill; new maps and legacy alias remain consistent. */
export function storedProviderBindings(policy: SourcePolicy, serialized: string | null | undefined, bindingId: string | null) {
  let value: unknown;
  try { value = serialized ? JSON.parse(serialized) : undefined; }
  catch { throw new HostedConnectorError('INVALID_PROVIDER_BINDINGS', 400); }
  return selectedProviderBindings(policy, value, bindingId);
}

/** Explicit page IDs only. URLs are input conveniences, never fetch destinations. */
export function notionPageId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new HostedConnectorError('INVALID_NOTION_PAGE', 400);
  let candidate = value;
  if (value.startsWith('https://')) {
    let url: URL;
    try { url = new URL(value); } catch { throw new HostedConnectorError('INVALID_NOTION_PAGE', 400); }
    const appPage = url.hostname === 'app.notion.com' && /^\/p\/[^/]+$/.test(url.pathname);
    if ((!appPage && !['notion.so', 'www.notion.so', 'notion.site', 'www.notion.site'].includes(url.hostname)) || url.port || url.username || url.password) {
      throw new HostedConnectorError('INVALID_NOTION_PAGE', 400);
    }
    candidate = url.pathname.split('/').pop() ?? '';
  }
  const match = candidate.match(/(?:^|-)([a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i);
  if (!match) throw new HostedConnectorError('INVALID_NOTION_PAGE', 400);
  return match[1].replaceAll('-', '').toLowerCase();
}
export function notionPageUrl(id: string) { return `https://www.notion.so/${notionPageId(id)}`; }
export function assertReadResource(binding: KnowledgeBindingContract, id: string) {
  if (!binding.readResources.includes(notionPageId(id))) throw new HostedConnectorError('RESOURCE_NOT_GRANTED', 403);
}
export function validateReadBinding(binding: KnowledgeBindingContract) {
  const roots = [binding.navigationRoot, ...binding.instructionRoots, ...binding.templateRoots];
  if (binding.version !== 1 || binding.revision !== binding.scope.grantRevision || binding.readResources.length > 12 ||
      !binding.readResources.length || new Set(binding.readResources).size !== binding.readResources.length ||
      binding.draftWriteResources.length || binding.relationResources.length ||
      [...roots, ...binding.readResources].some(id => notionPageId(id) !== id) ||
      roots.some(id => !binding.readResources.includes(id))) throw new HostedConnectorError('INVALID_READ_BINDING', 400);
  try { new Intl.DateTimeFormat('en', { timeZone: binding.timezone }); }
  catch { throw new HostedConnectorError('INVALID_TIMEZONE', 400); }
}
export function sourcePolicyFromRequest(value: unknown): SourcePolicy | undefined {
  if (value === undefined) return undefined;
  validateSourcePolicy(value);
  return structuredClone(value);
}
export function assertUnsupportedSourceSurface(value: unknown) {
  const policy = sourcePolicyFromRequest(value);
  if (policy?.mode === 'selected') throw new HostedConnectorError('SOURCE_SURFACE_UNSUPPORTED', 422);
}
export function assertSubmissionPolicy(saved: { policy: SourcePolicy; revision: number }, body: Record<string, unknown>) {
  const policy = sourcePolicyFromRequest(body.sourcePolicy);
  if (saved.policy.mode === 'selected' || policy?.mode === 'selected') {
    if (!policy || connectorDigest(policy) !== connectorDigest(saved.policy) || body.sourcePolicyRevision !== saved.revision ||
        typeof body.submissionId !== 'string' || !/^[a-f\d-]{36}$/i.test(body.submissionId)) {
      throw new HostedConnectorError('SOURCE_POLICY_STALE', 409);
    }
    if (body.webSearchEnabled === true || body.mode && body.mode !== 'normal' || body.agentMention || body.specialist ||
        body.pipeline || body.toolHints && (!Array.isArray(body.toolHints) || body.toolHints.length) ||
        body.artifactComments && (!Array.isArray(body.artifactComments) || body.artifactComments.length)) {
      throw new HostedConnectorError('STRICT_CONTEXT_UNSUPPORTED', 400);
    }
  }
  return saved.policy.mode === 'selected';
}

export interface GroundedStatement { sourceId: string; quote: string; explanation: string }
/** Extractive statements only: arbitrary model prose is never released as grounded fact. */
export function validateExtractiveAnswer(raw: string, evidence: readonly SourceEvidence[]): GroundedStatement[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new HostedConnectorError('UNGROUNDED_RESPONSE', 502); }
  const statements = (parsed as { statements?: unknown })?.statements;
  if (!Array.isArray(statements) || !statements.length || statements.length > 8) throw new HostedConnectorError('UNGROUNDED_RESPONSE', 502);
  return statements.map(item => {
    const e = evidence.find(e => e.sourceId === item?.sourceId && e.coverage !== 'metadata');
    if (!e || typeof item.quote !== 'string' || item.quote.trim().length < 12 || item.quote.length > 1500 ||
        !e.excerpt.includes(item.quote)) throw new HostedConnectorError('UNGROUNDED_RESPONSE', 502);
    // Do not release unconstrained model explanations. Only verified quotations.
    return { sourceId: e.sourceId, quote: item.quote, explanation: '' };
  });
}
