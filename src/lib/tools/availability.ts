import type { RequestContext } from '../request-context';

export function knowledgeTools({ kb, uploaded, linked, extraction, onDemand }: {
  kb: boolean; uploaded: boolean; linked: boolean; extraction: boolean; onDemand: boolean;
}) {
  const hidden = new Set<string>();
  if (!extraction || !uploaded) hidden.add('knowledge_extract');
  if (!kb && !linked && !(uploaded && onDemand)) {
    hidden.add('kb_search');
    hidden.add('kb_read');
  }
  if (!kb && !linked && !uploaded) hidden.add('kb_summary');
  return hidden;
}

// Only suppress optional tools for a scoped chat. Never use inventory as an
// authorization grant. Each tool still verifies the actual source at read time.
export async function unavailableTools(ctx: RequestContext) {
  const { isKnowledgeExtractEnabled } = await import('../document-traversal');
  const extraction = isKnowledgeExtractEnabled();
  if (!ctx.threadId) return new Set(['knowledge_extract']);
  try {
    const db = await import('../db/compat');
    const { chatFiles } = await import('../projects/context');
    const { isUploadOnDemandEnabled } = await import('../upload-processing');
    const [globals, categories, files, linked] = await Promise.all([
      db.getGlobalDocuments(),
      Promise.all((ctx.categoryIds ?? []).map(id => db.getDocumentsByCategory(id))),
      db.listUploadDocumentsByThread(ctx.threadId),
      chatFiles(ctx),
    ]);
    return knowledgeTools({
      kb: [...globals,...categories.flat()].some(doc => doc.status === 'ready'),
      uploaded: files.some(file => file.user_id === ctx.userId && (file.status === 'ready' || file.status === 'partial')),
      linked: linked.items.length > 0,
      extraction,
      onDemand: isUploadOnDemandEnabled(),
    });
  } catch {
    // Unknown inventory is not proof that there are no accessible documents.
    return new Set(['knowledge_extract']);
  }
}
