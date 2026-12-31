import * as budget from './budget';
import { flowRoles } from './flow-shapes';
import { deckSettings, readPolicy } from '../artifact-review/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { normalizeModelId } from '../model-compatibility';
import { numInRange } from '../tool-number';

// Run the production modules with isolated credentials, persistence and LLM calls.
function load<T>(path: string, mocks: Record<string, unknown>): T {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  mocks = { './budget': budget, '../pptxgen/budget': budget, ...mocks };
  const exports = {};
  new Function('exports', 'require', code)(exports, (key: string) => mocks[key] ?? {});
  return exports as T;
}

test('admin saves an eligible reviewer, preserves legacy settings, and can switch back to fallback', async () => {
  const { pptxGenTool: tool } = load<typeof import('../tools/pptx-gen')>('src/lib/tools/pptx-gen.ts', {
    '../tool-number': { numInRange },
    '../pptxgen/flow-shapes': { flowRoles },
    '../pptxgen/planning': { toolSchema: () => ({}) },
  });
  let admin = true;
  let row = { config: { defaultTheme: 'corporate' } as Record<string, unknown>, isEnabled: true };
  const { PATCH } = load<typeof import('../../app/api/admin/tools/[toolName]/route')>(
    'src/app/api/admin/tools/[toolName]/route.ts',
    {
      'next/server': { NextResponse: Response },
      '@/lib/auth': { getCurrentUser: async () => ({ isAdmin: admin }) },
      '@/lib/db/compat/tool-config': {
        getToolConfig: async () => row,
        updateToolConfig: async (_: string, { config }: { config: Record<string, unknown> }) =>
          (row = { ...row, config }),
      },
      '@/lib/db/compat': { upsertToolConfigAsync: async () => {} },
      '@/lib/tools': {
        getTool: () => tool,
        initializeTools: async () => {},
        validateToolConfig: (_: string, config: Record<string, unknown>) => tool.validateConfig!(config),
      },
      '@/lib/llm-fallback': { isEligibleFallbackModel: async (id: string) => id === 'available' },
    },
  );
  const save = async (config: Record<string, unknown>) =>
    (
      await PATCH({ json: async () => ({ config }) } as unknown as Parameters<typeof PATCH>[0], {
        params: Promise.resolve({ toolName: 'pptx_gen' }),
      })
    ).status;
  assert.equal(await save({ reviewerModel: 'available', autoCorrect: false }), 200);
  assert.deepEqual({ ...row.config }, { defaultTheme: 'corporate', reviewerModel: 'available', autoCorrect: false });
  assert.equal(await save({ reviewerOutputTokens: 128000 }), 200);
  for (const invalid of [0, -5, 1.5, 128001, null, '64000', false])
    assert.equal(await save({ reviewerOutputTokens: invalid }), 400);
  assert.equal(row.config.reviewerOutputTokens, 128000);
  assert.equal(await save({ reviewerModel: 'retired' }), 400);
  assert.equal(await save({ reviewEnabled: 'false' }), 400);
  assert.equal(row.config.reviewerModel, 'available');
  assert.equal(await save({ reviewerModel: '' }), 200);
  assert.equal(row.config.reviewerModel, '');
  admin = false;
  assert.equal(await save({ reviewerModel: 'available' }), 403);
});

test('live preference is resolved at review time and sends tool-free JPEG messages to the selected model', async () => {
  let pin = 'first';
  let logged = 0;
  const sent: number[] = [];
  const { presentationReviewer } = load<typeof import('./reviewer-model')>(
    'src/lib/pptxgen/reviewer-model.ts',
    {
      '../model-compatibility': { normalizeModelId },
      '../llm-fallback': {
        getEligibleFallbackModels: async () => [
          { id: 'first', maxInputTokens: 200000, maxOutputTokens: 24000 },
          { id: 'second', maxInputTokens: 200000, maxOutputTokens: 160000 },
        ],
        fallbackCost: () => 2,
      },
      '../db/compat/config': { getLlmFallbackSettings: async () => ({ universalFallback: pin }) },
      '../provider-credential': {
        resolveProviderCredentialForRequest: async () => ({ available: true, credentialId: 'scope' }),
      },
      '../agent/llm-router': { detectProvider: () => 'provider' },
      '../request-context': { getRequestContext:()=>({}), runWithContextAsync: (_: unknown, fn: () => unknown) => fn() },
      '../token-logger': {
        recordTokenUsage: (entry: { totalTokens: number; credentialId: string }) => {
          assert.equal(entry.credentialId, 'scope');
          logged += entry.totalTokens;
        },
      },
      '../openai': {
        generateToolCompletion: async (
          spec: { model: string },
          messages: { content: unknown }[],
          tools: unknown, _choice: unknown, _temperature: unknown, limit: number,
        ) => {
          sent.push(limit);
          assert.equal(spec.model, 'second');
          assert.equal(tools, undefined);
          assert.deepEqual(messages[1].content, [
            { type: 'text', text: 'deck' },
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AA==' } },
          ]);
          return { content: '{}', tokens_used: 23 };
        },
      },
    },
  );
  const reviewer = presentationReviewer({})!;
  assert.equal((await reviewer.resolve())?.id, 'first');
  pin = 'second';
  const model = await reviewer.resolve();
  assert.ok(model);
  await reviewer.complete(model, {
    system: 'Review',
    data: 'deck',
    images: ['AA=='],
    signal: new AbortController().signal,
  });
  const raised = presentationReviewer({ reviewerOutputTokens: 128000 })!;
  const larger = (await raised.resolve())!;
  assert.equal(larger.maxOutputTokens, 128000);
  for (const maxOutputTokens of [larger.maxOutputTokens, 12000]) {
    await raised.complete({ ...larger, maxOutputTokens }, {
      system: 'Review', data: 'deck', images: ['AA=='], signal: new AbortController().signal,
    });
  }
  assert.deepEqual(sent, [64000, 128000, 12000]);
  assert.equal(logged, 69);
});

test('reviewer backup respects named pins, price ranking, independent authorship and retry limit', async () => {
  let limit = 2;
  const { presentationReviewer } = load<typeof import('./reviewer-model')>(
    'src/lib/pptxgen/reviewer-model.ts',
    {
      '../model-compatibility': { normalizeModelId },
      '../llm-fallback': {
        getEligibleFallbackModels: async () => ['author', 'named', 'other', 'unknown'].map((id) => ({ id })),
        fallbackCost: ({ id }: { id: string }) => (id === 'unknown' ? null : 1),
      },
      '../db/compat/config': {
        getLlmFallbackSettings: async () => ({ maxRetryAttempts: limit, universalFallback: 'author' }),
      },
    },
  );
  const fixed = presentationReviewer({ reviewerModel: 'named' }, 'author')!;
  assert.equal(await fixed.backup!(await fixed.resolve()), undefined);
  const optIn = presentationReviewer({ reviewerModel: 'named', reviewerFallback: true }, 'author')!;
  assert.equal((await optIn.backup!(await optIn.resolve()))?.id, 'other');
  const auto = presentationReviewer({}, 'provider/author')!;
  assert.equal((await auto.backup!(await auto.resolve()))?.id, 'other');
  limit = 1;
  assert.equal(await auto.backup!(await auto.resolve()), undefined);
});

test('PowerPoint roles apply to prepared slides, reject aliases on both routes and respect correction switches', async () => {
  const policy = readPolicy({ pptxAuthor: 'editor', reviewers: { pptx: 'critic' }, backupPinned: true });
  let eligible = ['provider/writer', 'editor', 'openai/editor', 'critic', 'backup'];
  let available = true;
  const calls: string[] = [];
  const models = load<typeof import('./reviewer-model')>('src/lib/pptxgen/reviewer-model.ts', {
    '../model-compatibility': { normalizeModelId },
    '../llm-fallback': {
      getEligibleFallbackModels: async () => eligible.map((id) => ({
        id, maxInputTokens: 200000, maxOutputTokens: id === 'backup' ? 96000 : 128000,
      })),
      fallbackCost: () => 1,
    },
    '../request-context': { getRequestContext: () => ({ browserModel: 'writer' }) },
    '../db/compat/config': { getLlmFallbackSettings: async () => ({ universalFallback: 'editor' }) },
    '../db/compat/tool-config': { getToolConfig: async () => ({ config: { reviewerModel: 'legacy', reviewerOutputTokens: 110000 } }) },
    '../artifact-review/config': { getPolicy: async () => policy, deckSettings, history: async () => [] },
    './author-model': { availableAuthor: async (id?: string) => available ? id : undefined },
    './author-repair': { presentationEditor: (id: string) => { calls.push(id); return async () => ({ groups: [], tokens: 0 }); } },
  });
  const shared = (await models.configuredPresentationReviewer())!;
  assert.equal(shared.editorId, 'editor');
  assert.deepEqual(calls, ['editor']);
  assert.equal((await shared.resolve())?.id, 'critic');
  assert.equal((await shared.resolve())?.maxOutputTokens, 110000);
  assert.equal((await shared.backup!(await shared.resolve()))?.maxOutputTokens, 96000);
  assert.equal((await shared.backup!(await shared.resolve()))?.id, 'backup');
  const config = deckSettings({}, policy);
  const conflict = (await models.presentationWorkflow({ ...config, reviewerModel: 'openai/editor' }, 'writer'))!;
  assert.equal(await conflict.resolve(), undefined);
  assert.equal((await conflict.backup!())?.id, 'critic');
  const strict = (await models.presentationWorkflow({ ...config, reviewerModel: 'provider/writer', reviewerFallback: false }, 'writer'))!;
  assert.equal(await strict.resolve(), undefined);
  assert.equal(await strict.backup!(), undefined);
  const automatic = (await models.presentationWorkflow({ ...config, reviewerModel: '' }, 'writer'))!;
  assert.equal((await automatic.resolve())?.id, 'critic');
  eligible = eligible.slice(0, 3);
  assert.equal(await automatic.resolve(), undefined);
  assert.equal(await automatic.backup!(), undefined);
  available = false;
  const inherited = (await models.presentationWorkflow(config, 'writer'))!;
  assert.equal(inherited.editorId, 'writer');
  assert.equal((await models.presentationWorkflow(config))?.author, undefined);
  assert.equal(await models.presentationWorkflow({ ...config, reviewEnabled: false }, 'writer'), undefined);
  for (const change of [{ autoCorrect: false }, { cycles: 0 }]) {
    const review = await models.presentationWorkflow({ ...config, ...change }, 'writer');
    assert.ok(review);
    assert.equal(review.author, undefined);
  }
});

test('image backup prefers the current global model over another proven visual reviewer, preserving PowerPoint policy', async () => {
  let global = 'global';
  let catalog = ['generator','named','proven','global'];
  const {presentationReviewer} = load<typeof import('./reviewer-model')>('src/lib/pptxgen/reviewer-model.ts', {
    '../model-compatibility':{normalizeModelId},
    '../llm-fallback':{getEligibleFallbackModels:async()=>catalog.map(id=>({id})),fallbackCost:()=>1},
    '../request-context':{getRequestContext:()=>({organizationId:11})},
    '../artifact-review/config':{history:async()=>[{at:new Date().toISOString(),format:'image',reviewer:'proven',passed:true,tokens:30}]},
    '../db/compat/config':{getLlmFallbackSettings:async()=>({universalFallback:global})},
  });
  const fixed = {reviewerModel:'named',reviewerFallback:true};
  const image = presentationReviewer(fixed,'generator',true,'artifact-review-image')!;
  const automatic = presentationReviewer({},'generator',true,'artifact-review-image')!;
  assert.equal((await image.resolve())?.id,'named');
  assert.equal((await image.backup!(await image.resolve()))?.id,'global');
  assert.equal((await presentationReviewer(fixed,'generator')!.backup!(await image.resolve()))?.id,'proven');
  assert.equal((await automatic.resolve())?.id,'global');
  global='proven';
  assert.equal((await automatic.resolve())?.id,'proven');
  catalog=['generator','global'];
  assert.equal(await image.resolve(),undefined);
  assert.equal((await image.backup!())?.id,'global');
  assert.equal(await presentationReviewer({...fixed,reviewerFallback:false},'generator',true,'artifact-review-image')!.backup!(),undefined);
  catalog=['generator'];
  assert.equal(await automatic.resolve(),undefined);
  assert.equal(await image.backup!(),undefined);
});
