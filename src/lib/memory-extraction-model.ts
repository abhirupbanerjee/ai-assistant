import { AUTO_MODEL_SENTINEL } from './auto-model-constants';
import { getChatModels } from './chat-models';
import { supportsInternalCompletionModel } from './llm-client';

/**
 * Missing or cleared settings leave the client's existing default intact.
 * Recheck explicit selections at use time. A disabled route must never
 * silently send conversation data to a different provider.
 */
export async function memoryExtractionOptions(
  selection: unknown,
  listModels: () => Promise<readonly { id: string }[]> = getChatModels,
): Promise<{ model?: string } | null> {
  if (selection == null) return {};
  if (typeof selection !== 'string' || !selection || selection !== selection.trim()
    || selection === AUTO_MODEL_SENTINEL || !supportsInternalCompletionModel(selection)) return null;

  const models = await listModels();
  return models.some(({ id }) => id === selection) ? { model: selection } : null;
}
