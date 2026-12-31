import { outputIntent } from '../image-gen/intent';
import type { Message } from '@/types';
import { requestedFiles } from '../artifact-review/batch';
import { requestsNoTools } from '../chat-tool-selection';
import { directDeckRequest, exportRetry } from './turn';
import { architectureIntent } from './architecture';

// Decide before dispatch. A model that only edits a prepared payload is
// never credited with writing the original slides.
export function dedicatedPresentation(message: string, history: Message[]) {
  if (
    !['default','deck'].includes(outputIntent(message).kind) ||
    requestsNoTools(message) ||
    requestedFiles(message).length ||
    /\b(?:xlsx?|excel|docx?|word document|pdf|html|spreadsheet|markdown|text only|outline only|no (?:slides?|pptx|powerpoint))\b/i.test(message)
  ) return false;
  if (directDeckRequest(message) || exportRetry(message, history)) return true;
  // Apply the same imperative/negation checks to architecture requests
  // which the app delivers as native PowerPoint diagrams by default.
  return /\b(?:architectures?|solution designs?)\b/i.test(message) &&
    architectureIntent(message).length > 0 &&
    directDeckRequest(message.replace(/\b(?:architectures?|solution designs?)\b/gi, 'presentation'));
}

// Re-evaluate organization credentials, enabled routes and health for each
// request. A stale pin must never be passed directly to a provider.
export async function availableAuthor(id: string | undefined) {
  if (!id) return;
  try {
    const { isEligibleFallbackModel } = await import('../llm-fallback');
    if (await isEligibleFallbackModel(id)) return id;
  } catch {
    // Unavailable catalog. Retain the original request's authorized route.
  }
  console.warn('[Presentation] Author unavailable, retaining request model', { model: id });
}

export async function defaultPresentationAuthor(categoryIds?: number[], toolRequired = true) {
  try {
    const { getPolicy } = await import('../artifact-review/config');
    const { pptxAuthor } = await getPolicy();
    if (!pptxAuthor) return;
    if (toolRequired) {
      const { isToolEnabled } = await import('../db/compat/tool-config');
      if (!(await isToolEnabled('pptx_gen'))) return;
      if (categoryIds?.length) {
        const { isToolEnabledForCategory } = await import('../db/compat/category-tool-config');
        if (!(await isToolEnabledForCategory('pptx_gen', categoryIds[0]))) return;
      }
    }
    return await availableAuthor(pptxAuthor);
  } catch {
    console.warn('[Presentation] Author settings unavailable, retaining request model');
  }
}

export async function presentationAuthorForTurn(
  message: string, history: Message[], categoryIds?: number[], explicitSelection = false,
) {
  // Leave the validated selection to normal capability and authorization checks.
  if (explicitSelection) return;
  if (dedicatedPresentation(message, history)) return defaultPresentationAuthor(categoryIds);
}
