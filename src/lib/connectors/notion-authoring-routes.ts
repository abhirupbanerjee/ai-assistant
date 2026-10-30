import type { NextRequest } from 'next/server';
import { getKnowledgeBinding, assertKnowledgeBindingLive, getNotionWriteGrant, saveNotionWriteGrant,
  notionAuthoringRepository, listNotionDraftReceipts, assertKnowledgeCategoryManagement } from '@/lib/db/compat';
import { knowledgeRequestPrincipal, knowledgeRouteError } from './knowledge-routes';
import { privateConnectorJson } from './notion-mcp-routes';
import { readHostedBody } from './hosted-http';
import { HostedConnectorError, hostedCapabilities } from './hosted-policy';
import { requireNotionWrites } from './notion-authoring-policy';
import { runNotionDraftTask } from './notion-authoring';
import { withNotionReader, readExplicitNotionPage } from './notion-reader';

async function json(request: NextRequest) {
  try { return JSON.parse(await readHostedBody(request.body, 16_384)) as unknown; }
  catch (e) { if (e instanceof HostedConnectorError) throw e; throw new HostedConnectorError('INVALID_JSON', 400); }
}
export async function notionWriteGrantRoute(request: NextRequest) {
  try {
    const p = await knowledgeRequestPrincipal(request, request.method !== 'GET');
    if (request.method === 'GET') {
      const bindingId = request.nextUrl.searchParams.get('bindingId') || '';
      const binding = await getKnowledgeBinding(p, bindingId);
      await assertKnowledgeCategoryManagement(p, binding.contract.scope.categoryId);
      return privateConnectorJson({ binding: { id: bindingId, revision: binding.revision, rootIds: binding.contract.readResources },
        grant: await getNotionWriteGrant(p, bindingId), capabilities: hostedCapabilities(), receipts: await listNotionDraftReceipts(p, bindingId) });
    }
    const raw = await json(request);
    const b = raw as Record<string, unknown> | null;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['bindingId', 'bindingRevision', 'expectedRevision', 'enabled', 'rootIds', 'confirmDraftWriteGrant'].includes(k)) ||
        b.confirmDraftWriteGrant !== true || typeof b.bindingId !== 'string' || !Number.isSafeInteger(b.bindingRevision) || Number(b.bindingRevision) < 1 ||
        !Number.isSafeInteger(b.expectedRevision) || Number(b.expectedRevision) < 0 || typeof b.enabled !== 'boolean' ||
        !Array.isArray(b.rootIds) || b.rootIds.length > 4 || b.rootIds.some(id => typeof id !== 'string')) throw new HostedConnectorError('EXPLICIT_DRAFT_WRITE_GRANT_REQUIRED', 400);
    if (b.enabled) {
      requireNotionWrites();
      const binding = await assertKnowledgeBindingLive(p, b.bindingId, Number(b.bindingRevision));
      for (const root of b.rootIds as string[]) {
        if (!binding.contract.readResources.includes(root)) throw new HostedConnectorError('ROOT_READ_GRANT_REQUIRED', 403);
        await withNotionReader(p, binding.contract.scope, async (handle, fetch) => await readExplicitNotionPage(handle, fetch, root, async () => {
          await assertKnowledgeBindingLive(p, b.bindingId as string, Number(b.bindingRevision));
        }, request.signal), request.signal);
      }
    }
    const grant = await saveNotionWriteGrant(p, { bindingId: b.bindingId, bindingRevision: Number(b.bindingRevision), expectedRevision: Number(b.expectedRevision), enabled: b.enabled, rootIds: b.rootIds as string[] });
    return privateConnectorJson({ grant });
  } catch (e) { return knowledgeRouteError(e); }
}
export async function notionDraftTaskRoute(request: NextRequest) {
  try {
    const p = await knowledgeRequestPrincipal(request, true);
    const receipt = await runNotionDraftTask(p, await json(request), notionAuthoringRepository, { signal: request.signal });
    return privateConnectorJson({ receipt });
  } catch (e) { return knowledgeRouteError(e); }
}
