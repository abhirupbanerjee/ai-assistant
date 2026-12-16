import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { resolveHostedPrincipal, resolveKnowledgeScope, assertKnowledgeBindingLive, listKnowledgeBindings,
  saveReadKnowledgeBinding, getThreadSourcePolicy, saveThreadSourcePolicy, getKnowledgeBinding, assertKnowledgeCategory, resolveSourcePolicyPrincipal, listKnowledgeCategories,
  listDriveBindings, listDriveBindingAccounts, saveDriveBinding, assertDriveBindingLive } from '@/lib/db/compat';
import { assertHostedRequest, matchesHostedOrigin, hostedSessionHash, privateConnectorJson } from './notion-mcp-routes';
import { readHostedBody } from './hosted-http';
import { hostedCallbackUrl, hostedCapabilities, HostedConnectorError } from './hosted-policy';
import { notionPageId, validateReadBinding, sourcePolicyFromRequest, selectedProviderBindings } from './knowledge-policy';
import { normalizeDriveResource } from './drive-reader';
import type { DriveBinding } from '@/lib/db/drive-bindings-types';
import { withNotionReader, readExplicitNotionPage } from './notion-reader';
import type { KnowledgeBindingContract } from '@/types/hosted-connectors';
import { strictSourceModelError } from './source-model-policy';

export async function knowledgeRequestPrincipal(request: NextRequest, mutation: boolean) {
  assertHostedRequest(request, mutation); hostedSessionHash(request);
  const user = await getCurrentUser();
  if (!user) throw new HostedConnectorError('AUTH_REQUIRED', 401);
  return await resolveHostedPrincipal(user.email);
}
export function knowledgeRouteError(error: unknown) {
  const e = error instanceof HostedConnectorError ? error : new HostedConnectorError('CONNECTOR_REQUEST_FAILED', 500);
  return privateConnectorJson({ error: e.code === 'STRICT_MODEL_UNSUPPORTED'
    ? strictSourceModelError(true, null, false) : e.code, code: e.code }, e.status);
}
async function bodyJson(request: NextRequest) {
  let body: unknown;
  try { body = JSON.parse(await readHostedBody(request.body, 16_384)); }
  catch (e) { if (e instanceof HostedConnectorError) throw e; throw new HostedConnectorError('INVALID_JSON', 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HostedConnectorError('INVALID_JSON', 400);
  return body as Record<string, unknown>;
}
export async function knowledgeBindingRoute(request: NextRequest) {
  try {
    const p = await knowledgeRequestPrincipal(request, request.method !== 'GET');
    if (request.method === 'GET') return privateConnectorJson({ bindings: await listKnowledgeBindings(p), categories: await listKnowledgeCategories(p) });
    const body = await bodyJson(request);
    if (body.confirmReadGrant !== true || typeof body.connectionId !== 'string' || typeof body.categoryId !== 'number' ||
        !Array.isArray(body.readResources) || body.readResources.length > 12 ||
        typeof body.timezone !== 'string' || typeof body.expectedRevision !== 'number' || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 ||
        (body.bindingId !== undefined && typeof body.bindingId !== 'string')) throw new HostedConnectorError('EXPLICIT_READ_GRANT_REQUIRED', 400);
    const scope = await resolveKnowledgeScope(p, body.connectionId, body.categoryId, body.expectedRevision + 1);
    if (body.bindingId) {
      // Rebinding requires current category ownership too, not just ownership of the new category.
      const previous = await getKnowledgeBinding(p, body.bindingId as string);
      if (previous.revision !== body.expectedRevision) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
      await assertKnowledgeCategory(p, previous.contract.scope.categoryId);
    }
    const ids = (value: unknown) => {
      if (!Array.isArray(value) || value.length > 12) throw new HostedConnectorError('INVALID_ROOTS', 400);
      return value.map(notionPageId);
    };
    const contract: KnowledgeBindingContract = { version: 1, scope, revision: scope.grantRevision,
      navigationRoot: notionPageId(body.navigationRoot), instructionRoots: ids(body.instructionRoots ?? []),
      templateRoots: ids(body.templateRoots ?? []), readResources: ids(body.readResources),
      draftWriteResources: [], relationResources: [], schemaHashes: {}, timezone: body.timezone };
    validateReadBinding(contract);
    const id = await saveReadKnowledgeBinding(p, contract, body.bindingId as string | undefined, body.expectedRevision);
    return privateConnectorJson({ id, contract });
  } catch (e) { return knowledgeRouteError(e); }
}
export async function knowledgeDiscoveryRoute(request: NextRequest) {
  try {
    const p = await knowledgeRequestPrincipal(request, true);
    const body = await bodyJson(request);
    if (typeof body.connectionId !== 'string' || typeof body.categoryId !== 'number' || body.confirmRootRead !== true) {
      throw new HostedConnectorError('EXPLICIT_ROOT_READ_REQUIRED', 400);
    }
    const root = notionPageId(body.navigationRoot);
    const scope = await resolveKnowledgeScope(p, body.connectionId, body.categoryId);
    const page = await withNotionReader(p, scope, async (handle, entry) => await readExplicitNotionPage(handle, entry, root, async id => {
      if (id !== root) throw new HostedConnectorError('RESOURCE_NOT_GRANTED', 403);
      const current = await resolveKnowledgeScope(p, scope.connectionId, scope.categoryId);
      if (current.generation !== scope.generation) throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
    }, request.signal), request.signal);
    // A root proof is not a binding and linked pages are NOT granted or read.
    return privateConnectorJson({ root: page.resourceId, location: page.location, contentHash: page.contentHash,
      coverage: page.partial ? 'partial' : 'body', preview: page.body.slice(0, 2000),
      candidates: page.linkedPages.map(resourceId => ({ resourceId, granted: false })), wholeWorkspaceSearch: false });
  } catch (e) { return knowledgeRouteError(e); }
}
export const threadSourceRouteServices = { getCurrentUser, resolveSourcePolicyPrincipal, getThreadSourcePolicy, saveThreadSourcePolicy, hostedCapabilities };
export async function threadSourcesRoute(request: NextRequest, threadId: string, services = threadSourceRouteServices) {
  try {
    // Reading a saved policy / explicitly choosing Auto must work after an authority kill switch.
    // No provider or binding access is authorized by this flag-independent session check.
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) throw new HostedConnectorError('USER_SURFACE_REQUIRED', 403);
    hostedSessionHash(request);
    const origin = new URL(hostedCallbackUrl()).origin;
    if (!matchesHostedOrigin(request,origin) || request.headers.get('sec-fetch-site') === 'cross-site' || request.method !== 'GET' &&
        request.headers.get('origin') !== origin) throw new HostedConnectorError('CSRF_REJECTED', 403);
    const user = await services.getCurrentUser();
    if (!user) throw new HostedConnectorError('AUTH_REQUIRED', 401);
    const p = await services.resolveSourcePolicyPrincipal(user.email);
    if (request.method === 'GET') return privateConnectorJson(await services.getThreadSourcePolicy(p, threadId));
    const body = await bodyJson(request);
    const policy = sourcePolicyFromRequest(body.policy);
    if (!policy || typeof body.expectedRevision !== 'number' || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 ||
        (body.bindingId != null && typeof body.bindingId !== 'string')) throw new HostedConnectorError('INVALID_SOURCE_POLICY', 400);
    if (policy.mode === 'selected' && !services.hostedCapabilities().authoritativeReads) {
      throw new HostedConnectorError('SELECTED_PROVIDER_UNAVAILABLE', 422);
    }
    const providerBindings = selectedProviderBindings(policy, body.providerBindings, body.bindingId);
    return privateConnectorJson(await services.saveThreadSourcePolicy(p, threadId, policy, providerBindings.notion ?? null, body.expectedRevision, providerBindings));
  } catch (e) { return knowledgeRouteError(e); }
}
export const sourceAvailabilityServices = { knowledgeRequestPrincipal, hostedCapabilities, listKnowledgeBindings, assertKnowledgeBindingLive, listDriveBindings, assertDriveBindingLive };
export async function sourceAvailabilityRoute(request: NextRequest, services = sourceAvailabilityServices) {
  try {
    const p = await services.knowledgeRequestPrincipal(request, false);
    const capabilities = services.hostedCapabilities();
    if (!capabilities.authoritativeReads) return privateConnectorJson({ capabilities, bindings: [], providers:
      ['notion', 'google_drive', 'onedrive'].map(id => ({ id, available: false, reason: 'Authoritative reads are disabled' })) });
    const bindings = await services.listKnowledgeBindings(p);
    const notion = await Promise.all(bindings.map(async b => {
      try { await services.assertKnowledgeBindingLive(p, b.id); return { id: b.id, revision: b.revision,
        provider: 'notion' as const, categoryId: b.contract.scope.categoryId, root: b.contract.navigationRoot }; }
      catch { return null; }
    }));
    const drive = await Promise.all((await services.listDriveBindings(p)).map(async b => {
      try {
        const live = await services.assertDriveBindingLive(p, b.id, b.revision);
        return { id: live.id, revision: live.revision, provider: live.provider, categoryId: live.categoryId, root: live.resourceIds[0] ?? '' };
      } catch { return null; }
    }));
    const verified = [...notion, ...drive].filter(b => b !== null);
    return privateConnectorJson({ capabilities, bindings: verified, providers:
      (['notion', 'google_drive', 'onedrive'] as const).map(id => ({ id, available: verified.some(b => b.provider === id),
        reason: 'Requires an enabled provider, your connected account, and a live explicit binding in this conversation category' })) });
  } catch (e) { return knowledgeRouteError(e); }
}

/** Explicit allowlist: never spread an internal Drive binding into an HTTP response. */
export function publicDriveBinding(binding: DriveBinding) {
  return { id: binding.id, revision: binding.revision, provider: binding.provider, categoryId: binding.categoryId,
    accountId: binding.accountId, resourceIds: binding.resourceIds };
}
export const driveBindingRouteServices = { knowledgeRequestPrincipal, listDriveBindings, listDriveBindingAccounts,
  listKnowledgeCategories, assertDriveBindingLive, saveDriveBinding, hostedCapabilities };
export async function driveBindingsRoute(request: NextRequest, services = driveBindingRouteServices) {
  try {
    const p = await services.knowledgeRequestPrincipal(request, request.method !== 'GET');
    if (!services.hostedCapabilities().authoritativeReads) throw new HostedConnectorError('SELECTED_PROVIDER_UNAVAILABLE', 422);
    if (request.method === 'GET') {
      const bindings = await Promise.all((await services.listDriveBindings(p)).map(async binding => {
        try { await services.assertDriveBindingLive(p, binding.id, binding.revision); return { ...publicDriveBinding(binding), live: true }; }
        catch { return { ...publicDriveBinding(binding), live: false }; }
      }));
      return privateConnectorJson({ bindings, accounts: await services.listDriveBindingAccounts(p), categories: await services.listKnowledgeCategories(p) });
    }
    if (request.method !== 'POST' && request.method !== 'PUT') throw new HostedConnectorError('METHOD_NOT_ALLOWED', 405);
    const body = await bodyJson(request);
    if (body.confirmReadGrant !== true || !['google_drive', 'onedrive'].includes(body.provider as string) ||
        typeof body.accountId !== 'string' || !body.accountId || typeof body.categoryId !== 'number' || !Number.isSafeInteger(body.categoryId) || body.categoryId <= 0 ||
        !Array.isArray(body.resourceIds) || !body.resourceIds.length || body.resourceIds.length > 12 ||
        !Number.isSafeInteger(body.expectedRevision) || (body.expectedRevision as number) < 0 ||
        (request.method === 'PUT' ? typeof body.bindingId !== 'string' || !body.bindingId || (body.expectedRevision as number) <= 0 : body.bindingId !== undefined || body.expectedRevision !== 0)) {
      throw new HostedConnectorError('EXPLICIT_READ_GRANT_REQUIRED', 400);
    }
    const provider = body.provider as 'google_drive' | 'onedrive';
    let resourceIds: string[];
    try { resourceIds = body.resourceIds.map(value => normalizeDriveResource(provider, value)); }
    catch { throw new HostedConnectorError('DRIVE_INVALID_RESOURCES', 400); }
    if (new Set(resourceIds).size !== resourceIds.length) throw new HostedConnectorError('DRIVE_DUPLICATE_RESOURCES', 400);
    const binding = await services.saveDriveBinding(p, { provider, accountId: body.accountId, categoryId: body.categoryId, resourceIds },
      request.method === 'PUT' ? body.bindingId as string : undefined, request.method === 'PUT' ? body.expectedRevision as number : undefined);
    return privateConnectorJson({ binding: publicDriveBinding(binding) });
  } catch (e) { return knowledgeRouteError(e); }
}
