import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { normalizeModelId } from '../model-compatibility';
import { readPolicy } from './config';
import { policySchema } from './settings';
import { getRequestContext, runWithContextAsync } from '../request-context';

test('reviewer settings allow sparse format overrides and validate both keys and values', () => {
  const reviewers = { pptx: '', html: 'reviewer' };
  assert.deepEqual(policySchema.parse({ reviewers }).reviewers, reviewers);
  assert.deepEqual(policySchema.parse({}).reviewers, {});
  assert.equal(policySchema.safeParse({ reviewers: { unknown: 'reviewer' } }).success, false);
  assert.equal(policySchema.safeParse({ reviewers: { html: 'x'.repeat(257) } }).success, false);
});

test('admin controls verify organization eligibility, reject incomplete saves and reload per-format overrides', async () => {
  let saved = policySchema.parse({}),
    role = 'admin';
  const mocks: Record<string, unknown> = {
    'next/server': { NextResponse: Response },
    '@/lib/model-compatibility': { normalizeModelId },
    '@/lib/db/compat/tool-config': { getToolConfig: async () => ({ config: { reviewerModel: 'openai/live' } }) },
    '@/lib/auth': {
      getCurrentUser: async () => ({ role, email: 'admin@example.test' }),
      isAdminRole: (r: string) => r === 'admin',
    },
    '@/lib/org-membership': { resolveUserOrganizationId: async () => 11 },
    '@/lib/request-context': { runWithContextAsync },
    '@/lib/llm-fallback': {
      getEligibleFallbackModels: async () => {
        assert.equal(getRequestContext().organizationId, 11);
        return ['live', 'anthropic/live', 'independent'].map((id) => ({ id, displayName: id }));
      },
    },
    '@/lib/artifact-review/settings': { policySchema },
    '@/lib/artifact-review/config': { getPolicy: async () => saved, history: async () => [] },
    '@/lib/db/compat/config': {
      getLlmFallbackSettings: async () => ({ universalFallback: null }),
      setSetting: async (key: string, value: typeof saved) => {
        assert.equal(key, 'artifact-review');
        saved = value;
      },
    },
  };
  const code = ts.transpileModule(
    readFileSync('src/app/api/admin/settings/artifact-review/route.ts', 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const api = {} as typeof import('../../app/api/admin/settings/artifact-review/route');
  new Function('exports', 'require', code)(api, (key: string) => mocks[key]);
  const save = (data: unknown) =>
    api.PUT(new Request('https://local.test', { method: 'PUT', body: JSON.stringify(data) }));
  assert.equal((await save({ enabled: false })).status, 400);
  assert.deepEqual(readPolicy({ ...saved, minorLimit: 0 }), saved);
  assert.equal((await save({ ...saved, minorLimit: 1 })).status, 400);
  assert.equal((await save({ ...saved, cycles: 1 })).status, 200);
  assert.equal((await (await api.GET()).json()).settings.cycles, 1);
  assert.equal((await save({ ...saved, reviewers: { docx: 'live', image: 'retired' } })).status, 400);
  assert.deepEqual(saved.reviewers, {});
  assert.equal((await save({ ...saved, reviewers: { docx: 'live', image: '' } })).status, 200);
  assert.deepEqual((await (await api.GET()).json()).settings.reviewers, { docx: 'live', image: '' });
  assert.equal((await save({ ...saved, reviewers: { docx: '' } })).status, 200);
  assert.equal((await (await api.GET()).json()).inheritedReviewer, 'openai/live');
  for (const pptxAuthor of ['live', 'not-enabled', ' live ', null, 3, 'a'.repeat(257)]) {
    assert.equal((await save({ ...saved, pptxAuthor })).status, 400);
  }
  assert.equal((await save({ ...saved, pptxAuthor: 'live', reviewers: { pptx: 'anthropic/live' } })).status, 400);
  assert.equal(saved.pptxAuthor, '');
  assert.equal((await save({ ...saved, pptxAuthor: 'live', reviewers: { pptx: 'independent' } })).status, 200);
  const { pptxAuthor, ...legacy } = (await (await api.GET()).json()).settings;
  assert.equal(pptxAuthor, 'live');
  assert.equal((await save(legacy)).status, 200);
  assert.equal(saved.pptxAuthor, 'live');
  assert.equal((await save({ ...saved, pptxAuthor: '', reviewers: { pptx: '' } })).status, 200);
  assert.equal(saved.pptxAuthor, '');
  role = 'user';
  assert.equal((await save(saved)).status, 403);
  assert.equal((await api.GET()).status, 403);
});
