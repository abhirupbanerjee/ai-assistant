import { reviewerOutputTokens } from './budget';
import { normalizeModelId } from '../model-compatibility';
import type { PptxGenConfig } from '@/types/pptx-gen';
import type { ReviewOptions } from './review-agent';

// The fallback catalog is already scoped to the request's organization,
// routes and credentials, filtered for health and vision, and ranked by cost.
export function chooseReviewer<T extends { id: string; priced: boolean }>(
  eligible: T[],
  explicit: string | undefined,
  fallback: string | null,
  author?: string,
  independent = false,
) {
  const different = (m: T) => !author || normalizeModelId(m.id) !== normalizeModelId(author);
  if (explicit) return eligible.find((m) => m.id === explicit && (!independent || different(m)));
  const pinned = eligible.find((m) => m.id === fallback);
  if (pinned && different(pinned)) return pinned;
  return (
    eligible.find((m) => m.priced && different(m)) ??
    (independent ? undefined : (pinned ?? eligible.find((m) => m.priced)))
  );
}

// Prefer evidence of a complete visual check over an untested capability
// flag when selecting an emergency backup. History never expands eligibility.
export function visualBackup<T extends { id: string }>(
  models: T[],
  history: { at: string; format: string; passed: boolean; reviewer?: string; tokens: number }[],
  preferred: string | null,
) {
  const recent = new Set(
    history
      .filter(
        (r) =>
          r.passed &&
          r.tokens > 0 &&
          r.format !== 'chart' &&
          r.format !== 'md' &&
          Date.parse(r.at) >= Date.now() - 86400000,
      )
      .map((r) => r.reviewer),
  );
  const proven = models.filter((m) => recent.has(m.id));
  return proven.find((m) => m.id === preferred) ?? proven[0];
}

// The batch planner further limits PowerPoint responses to the context left
// after the images, instructions and evidence. Other artifact stages keep their cap.
export function reviewBudget(stage: string, input: number, output: number, configured?: number) {
  return stage === 'presentation-review'
    ? Math.min(input, output, reviewerOutputTokens(configured))
    : Math.min(output, 4096);
}

export function presentationReviewer(
  config: Partial<PptxGenConfig> & { cycles?: number },
  author?: string,
  independent = false,
  stage = 'presentation-review',
  editor?: string,
): ReviewOptions | undefined {
  if (config.reviewEnabled === false) return;
  const outputLimit = (input?: number | null, output?: number | null) =>
    reviewBudget(stage, input ?? 32768, output ?? 4096, config.reviewerOutputTokens);
  return {
    cycles: config.cycles,
    autoCorrect: config.autoCorrect !== false,
    async resolve() {
      const { getEligibleFallbackModels, fallbackCost } = await import('../llm-fallback');
      const { getLlmFallbackSettings } = await import('../db/compat/config');
      const [eligible, settings] = await Promise.all([getEligibleFallbackModels(), getLlmFallbackSettings()]);
      const selected = chooseReviewer(
        eligible.filter((m) => !editor || normalizeModelId(m.id) !== normalizeModelId(editor)).map((m) => ({
          id: m.id,
          priced: fallbackCost(m) !== null,
          ceiling: fallbackCost(m) === null ? undefined : Math.max(m.inputCostPer1M!, m.outputCostPer1M!),
          maxInputTokens: m.maxInputTokens ?? 32768,
          maxOutputTokens: outputLimit(m.maxInputTokens, m.maxOutputTokens),
        })),
        config.reviewerModel,
        settings.universalFallback,
        author,
        independent,
      );
      return selected;
    },
    async backup(previous) {
      if (config.reviewerModel && !config.reviewerFallback) return;
      const { getEligibleFallbackModels, fallbackCost } = await import('../llm-fallback');
      const { getLlmFallbackSettings } = await import('../db/compat/config');
      const [catalog, settings] = await Promise.all([getEligibleFallbackModels(), getLlmFallbackSettings()]);
      if ((settings.maxRetryAttempts ?? 2) < 2) return;
      const excluded = new Set(
        [previous?.id, config.reviewerModel, author, editor].filter((s): s is string => !!s).map(normalizeModelId),
      );
      const eligible = catalog.filter((m) => !excluded.has(normalizeModelId(m.id)));
      const globalImageReviewer = stage === 'artifact-review-image'
        ? eligible.find(m => m.id === settings.universalFallback)
        : undefined;
      let proven;
      if (!globalImageReviewer && !['artifact-review-md', 'artifact-review-chart'].includes(stage) && eligible.length) {
        try {
          const { history } = await import('../artifact-review/config');
          const { getRequestContext } = await import('../request-context');
          const rows = await history(getRequestContext().organizationId);
          proven = visualBackup(
            eligible.filter((m) => fallbackCost(m) !== null || m.id === settings.universalFallback),
            rows,
            settings.universalFallback,
          );
        } catch {
          /* Optional review history cannot block the normal fallback. */
        }
      }
      // Image review follows the administrator's global choice before a history-based alternative.
      const backup =
        globalImageReviewer ??
        proven ??
        eligible.find((m) => m.id === settings.universalFallback) ??
        eligible.find((m) => fallbackCost(m) !== null);
      if (!backup) return;
      return {
        id: backup.id,
        ceiling:
          fallbackCost(backup) === null
            ? undefined
            : Math.max(backup.inputCostPer1M!, backup.outputCostPer1M!),
        maxInputTokens: backup.maxInputTokens ?? 32768,
        maxOutputTokens: outputLimit(backup.maxInputTokens, backup.maxOutputTokens),
      };
    },
    async complete(model, input) {
      const { generateToolCompletion } = await import('../openai');
      const { detectProvider } = await import('../agent/llm-router');
      const { recordTokenUsage } = await import('../token-logger');
      const { resolveProviderCredentialForRequest } = await import('../provider-credential');
      const { runWithContextAsync, getRequestContext } = await import('../request-context');
      const parent=getRequestContext().generation;
      const provider = detectProvider(model.id);
      const credential = await resolveProviderCredentialForRequest(provider);
      if (!credential.available)
        throw Object.assign(Error('Reviewer credential unavailable'), { code: 'REVIEW_CREDENTIAL' });
      input.signal.throwIfAborted();
      const result = await runWithContextAsync({ generation: {
        signal:parent ? AbortSignal.any([input.signal,parent.signal]) : input.signal,
        check:async()=>{input.signal.throwIfAborted();await parent?.check();}},
        effort: { mode: 'standard', stage: 'critic' } }, () =>
        generateToolCompletion(
          { provider, model: model.id, temperature: undefined },
          [
            { role: 'system', content: input.system },
            {
              role: 'user',
              content: [
                { type: 'text', text: input.data },
                ...input.images.map((jpeg) => ({
                  type: 'image_url' as const,
                  image_url: { url: 'data:image/jpeg;base64,' + jpeg },
                })),
              ],
            },
          ],
          undefined,
          undefined,
          undefined,
          outputLimit(model.maxInputTokens, model.maxOutputTokens),
          45000,
          stage,
        ),
      );
      // Claude usage is captured in the SDK adapter, including rejected output.
      if (provider !== 'anthropic')
        recordTokenUsage({
          usage: result.usage,
          category: 'autonomous',
          model: model.id,
          totalTokens: result.tokens_used - (result.priorTokens ?? 0),
          credentialId: credential.credentialId,
          metadata: { stage },
        });
      const usage = result.usage as { completion_tokens?: number; output_tokens?: number } | undefined;
      const output = usage?.completion_tokens ?? usage?.output_tokens;
      if (
        !result.content?.trim() ||
        result.finishReason === 'length' ||
        result.finishReason === 'content_filter'
      ) {
        console.warn('[ArtifactReview] completion diagnostics', {
          stage,
          model: model.id,
          reason: ['length', 'stop', 'content_filter'].includes(result.finishReason ?? '')
            ? result.finishReason
            : 'unknown',
          output,
          limit: model.maxOutputTokens,
          reasoningPresent: !!result.thinkingContent,
        });
      }
      return { content: result.content, tokens_used: result.tokens_used, finishReason: result.finishReason };
    },
  };
}

// All application-level PowerPoint paths share the same reviewer and
// correction policy. The low-level renderer remains usable offline.
export async function presentationWorkflow(
  config: Partial<PptxGenConfig> & { cycles?: number; authorModel?: string },
  author?: string,
  sources = new Map<string, string>(),
) {
  if (config.reviewEnabled === false) return;
  const correct = config.autoCorrect !== false && config.cycles !== 0;
  const { availableAuthor } = await import('./author-model');
  const editor = correct ? (await availableAuthor(config.authorModel)) || author : undefined;
  const reviewer = presentationReviewer(config, author, true, 'presentation-review', editor)!;
  if (editor) {
    const { presentationEditor, validateRevision } = await import('./author-repair');
    reviewer.editorId = editor;
    reviewer.author = presentationEditor(editor, sources);
    reviewer.validateSources = (story, ids, signal) =>
      validateRevision({plan: {pages: story.slides}}, ids, sources, signal);
    reviewer.validate = (deck, ids, signal) => validateRevision(deck, ids, sources, signal);
  }
  return reviewer;
}

export async function configuredPresentationReviewer() {
  const { getToolConfig } = await import('../db/compat/tool-config');
  const { getRequestContext } = await import('../request-context');
  const context = getRequestContext();
  const tool = await getToolConfig('pptx_gen');
  const { deckSettings, getPolicy } = await import('../artifact-review/config');
  return presentationWorkflow(
    deckSettings(tool?.config ?? {}, await getPolicy()),
    context.browserModel ?? context.projectModel,
  );
}
