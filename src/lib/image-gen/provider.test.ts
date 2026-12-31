import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import * as catalog from './catalog';
import * as context from '../request-context';
import type { ImageGenConfig } from '@/types/image-gen';

// Run production boundaries with private temporary storage, no database or paid requests.
function load<T>(file: string, deps: Record<string, unknown>) {
  const code = ts.transpileModule(fs.readFileSync('src/lib/' + file + '.ts', 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', 'fetch', code)(
    exports,
    (k: string) => {
      if (!(k in deps)) throw Error('Unexpected module ' + k);
      return deps[k];
    },
    deps.fetch,
  );
  return exports as T;
}

test('configured family, native size, MIME, storage, diagnostics and listing use the real image path', async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'image-provider-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const buffer = await sharp({ create: { width: 2752, height: 1536, channels: 3, background: '#106080' } })
    .png()
    .toBuffer();
  const requests: { url: string; body?: string }[] = [];
  let status = 200,
    listed = 'gemini-3-pro-image',
    type = 'image/png',
    data = buffer.toString('base64');
  const adapter = load<typeof import('./providers/gemini-imagen')>('image-gen/providers/gemini-imagen', {
    '../catalog': catalog,
    '@/lib/request-context': context,
    '@/lib/provider-credential': {
      resolveProviderCredentialForRequest: async () => ({ available: true, apiKey: 'dummy' }),
    },
    fetch: async (url: string, opts: { body?: string }) => {
      assert.ok(!url.includes('dummy'));
      requests.push({ url, body: opts.body });
      return {
        ok: status === 200,
        status,
        json: async () =>
          opts.body
            ? {
                candidates: [{ content: { parts: [{ inlineData: { data, mimeType: type } }] } }],
                usageMetadata: { totalTokenCount: 1500 },
                modelVersion: 'reported',
              }
            : { name: 'models/' + listed, supportedGenerationMethods: ['generateContent'] },
      };
    },
  });
  const processor = load<typeof import('./image-processor')>('image-gen/image-processor', {
    sharp,
    '../disclaimer': {},
  });
  const saved: string[] = [];
  let config: ImageGenConfig;
  const factory = load<typeof import('./provider-factory')>('image-gen/provider-factory', {
    fs,
    path,
    '../output-directory': { getOutputDirectory: () => dir },
    uuid: { v4: randomUUID },
    '@/lib/request-context': context,
    './catalog': catalog,
    './providers/gemini-imagen': adapter,
    './providers/openai': {},
    './settings': { imageSettings: async (_: unknown, c: unknown) => c },
    './svg': {},
    '../token-logger': { recordTokenUsage: () => {} },

    './image-processor': processor,
    '../disclaimer': { getDisclaimerConfigIfEnabled: async () => null },
    '@/lib/db/compat': {
      getToolConfigAsync: async () => ({ isEnabled: true, config }),
      getThreadContext: async () => ({ exists: true }),
      addThreadOutput: async (...args: unknown[]) => ({ id: saved.push(String(args[6])) }),
    },
    '../artifact-review/media': {
      reviewImage: async (candidate: { buffer: Buffer }) => ({
        candidate,
        review: {
          passed: true,
          verified: 'render',
          digest: createHash('sha256').update(candidate.buffer).digest('hex'),
        },
      }),
    },
  });
  config = structuredClone(factory.IMAGE_GEN_DEFAULTS);
  config.defaultResolution = '2K';
  config.providers.gemini.proModel = config.providers.gemini.defaultModel = 'gemini-3-pro-image-preview';
  assert.equal((await adapter.testGeminiConnection(config.providers.gemini)).success, true);
  listed = 'gemini-text';
  assert.equal((await adapter.testGeminiConnection(config.providers.gemini)).success, false);
  assert.ok(requests.every((r) => !r.body));
  const result = await context.runWithContextAsync(
    {
      threadId: 'thread',
      imageBrief: { key: 'data', architecture: true, png: true, inventory: [], links: [] },
    },
    () => factory.generateImage({ prompt: 'Data architecture', style: 'infographic' }),
  );
  assert.equal(result.success, true, JSON.stringify(result.error));
  assert.equal(config.providers.gemini.proModel, 'gemini-3-pro-image-preview');
  assert.match(requests.at(-1)!.url, /gemini-3-pro-image:generateContent$/);
  const sent = JSON.parse(requests.at(-1)!.body!);
  assert.deepEqual(sent.generationConfig.imageConfig, { imageSize: '2K', aspectRatio: '16:9' });
  assert.doesNotMatch(sent.contents[0].parts[0].text, /TIER 1|Hero statistic|panel grid/);
  assert.match(sent.contents[0].parts[0].text, /workplace-appropriate/);
  const meta = JSON.parse(saved[0]);
  assert.equal(meta.diagnostics.originalWidth, 2752);
  assert.equal(meta.diagnostics.modelVersion, 'reported');
  assert.equal(meta.diagnostics.usage.totalTokenCount, 1500);
  assert.equal(meta.width, 2048);
  assert.equal(meta.height, 1143);
  assert.equal(meta.diagnostics.outputEstimateUsd, 0.134);
  assert.equal(catalog.imageMime(fs.readFileSync(result.imageHint!.filepath)), 'image/png');
  assert.equal(catalog.imageMime(fs.readFileSync(path.join(dir, meta.thumbnailFilename))), 'image/webp');
  assert.equal(result.imageHint!.url, '/api/documents/1/download');
  let ownsThread = true;
  const download = load<typeof import('../../app/api/documents/[docId]/download/route')>(
    '../app/api/documents/[docId]/download/route',
    {
      fs,
      'next/server': { NextResponse: Response },
      '@/lib/auth': { getCurrentUser: async () => ({ id: 'owner' }) },
      '@/lib/users': { getUserId: async () => 123 },
      '@/lib/db/compat/threads': { userOwnsThread: async () => ownsThread },
      '@/lib/image-gen/catalog': catalog,
      '@/lib/docgen/document-generator': {
        getDocument: async () => ({
          threadId: 'thread',
          fileType: 'image',
          filepath: result.imageHint!.filepath,
          filename: 'sample.png',
        }),
        incrementDownloadCount: async () => {},
      },
    },
  );
  const get = (suffix = '') =>
    download.GET(
      { nextUrl: new URL('https://example.invalid' + result.imageHint!.url + suffix) } as Parameters<
        typeof download.GET
      >[0],
      { params: Promise.resolve({ docId: '1' }) },
    );
  for (const [suffix, mime, file] of [
    ['', 'image/png', result.imageHint!.filepath],
    ['?thumbnail=true', 'image/webp', path.join(dir, meta.thumbnailFilename)],
  ]) {
    const response = await get(suffix);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), mime);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(file));
  }
  ownsThread = false;
  assert.equal((await get()).status, 404);
  assert.equal((await get('?thumbnail=true')).status, 404);
  await adapter.generateWithGoogle(
    { prompt: 'test', aspectRatio: '1:1', resolution: '4K' },
    'gemini-nano-banana-3',
    config.providers.gemini,
  );
  assert.deepEqual(JSON.parse(requests.at(-1)!.body!).generationConfig.imageConfig, {
    imageSize: '4K',
    aspectRatio: '1:1',
  });
  type = 'image/jpeg';
  assert.equal((await factory.generateImage({ prompt: 'test' })).success, false);
  data = '';
  assert.equal((await factory.generateImage({ prompt: 'test' })).success, false);
  for (status of [400, 403, 404, 429, 503])
    assert.equal((await factory.generateImage({ prompt: 'test' })).success, false);
  assert.equal(saved.length, 1);
  assert.equal(catalog.getGoogleCost('unknown'), undefined);
  assert.equal(catalog.getGoogleCost('gemini-nano-banana-3', '2K'), 0.0504);
  assert.equal(catalog.getGoogleCost('gemini-3-pro-image', '512'), undefined);
});

test('interrupted image dispatch reconciles the stored digest without another paid call', async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'image-checkpoint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filepath = path.join(dir, 'data.png');
  const bytes = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#106080' } })
    .png()
    .toBuffer();
  fs.writeFileSync(filepath, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const row = {
    id: 7,
    thread_id: 't',
    file_type: 'image',
    filepath,
    file_size: bytes.length,
    generation_config: JSON.stringify({
      view: 'data',
      width: 20,
      height: 10,
      review: { passed: true, verified: 'render', digest },
    }),
  };
  const recovery = load<typeof import('../artifact-recovery')>('artifact-recovery', {
    'node:fs/promises': fs.promises,
    'node:crypto': await import('node:crypto'),
    'node:fs': fs,
    './db/compat/threads': { getThreadOutputById: async () => row },
  });
  const { HtmlRecovery } = load<typeof import('../docgen/html/recovery')>('docgen/html/recovery', {
    'node:crypto': { randomUUID },
    '../../request-context': context,
    kysely: {},
    '../../db/kysely': {},
    '../../artifact-recovery': recovery,
  });
  const checkpoint = new HtmlRecovery({ messageId: 'm', threadId: 't', owner: 1, categories: [] });
  const step: import('../docgen/html/recovery').Step = { name: 'image_gen', raw: '{}' };
  checkpoint.state = {
    kind: 'artifact',
    title: 'image',
    outline: '',
    model: 'test',
    steps: [step],
    total: 1,
    chapters: [],
    output_id: null,
  };
  checkpoint.mark = async (_, patch) => {
    Object.assign(step, patch);
  };
  let calls = 0;
  const run = () =>
    checkpoint.execute(0, step.name, step.raw, async () => {
      calls++;
      throw Error('interrupted');
    });
  await assert.rejects(run, /interrupted/);
  assert.ok(step.imageStarted);
  const interrupted = { ...step };
  assert.equal(JSON.parse(await run()).error.code, 'IMAGE_SAVE_UNCONFIRMED');
  checkpoint.state.steps[0] = { ...interrupted, output: 7, digest };
  const restored = JSON.parse(await run());
  assert.equal(restored.digest, digest);
  assert.equal(restored.imageHint.url, '/api/documents/7/download');
  assert.equal(restored.metadata.view, 'data');
  fs.writeFileSync(filepath, Buffer.alloc(bytes.length));
  await assert.rejects(run, /unavailable/);
  assert.equal(calls, 1);
});
import { review, type Job } from '../artifact-review/agent';
import { policySchema } from '../artifact-review/settings';
import * as delivery from './delivery';
import { outputIntent } from './intent';
import * as xml from '@xmldom/xmldom';

const svgLib = load<typeof import('./svg')>('image-gen/svg', {
  '@xmldom/xmldom': xml,
  sharp,
  '../disclaimer': { getDisclaimerText: () => 'AI & review' },
});
const drawing =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><g id="components"><rect width="1600" height="900" style="fill:#eef"/><text x="64" y="100" font-size="32">API</text></g></svg>';
test('editable SVG preserves shapes and text, rejects active or external content, and renders its own preview', async () => {
  const options = {
    format: 'png' as const,
    maxDimension: 1024,
    quality: 80,
    generateThumbnail: true,
    thumbnailSize: 240,
  };
  const svg = await svgLib.processSvg(Buffer.from(drawing), options);
  assert.equal(svg.metadata.width, 1024);
  assert.match(svg.main.toString(), /<g id="components">/);
  assert.match(svg.main.toString(), />API<\/text>/);
  assert.equal((await sharp(svg.thumbnail!).metadata()).width, 240);
  for (const fragment of [
    '<script/>',
    '<foreignObject/>',
    '<image href="x"/>',
    '<rect onload="foo"/>',
    '<path style="fill:url(https://example.org)"/>',
    '<use href="#components"/>',
    '<style/>',
    '<svg/>',
    '<path fill="url(&#104;ttps://example.org)"/>',
  ]) {
    await assert.rejects(svgLib.processSvg(Buffer.from(drawing.replace('<g ', fragment + '<g ')), options));
  }
  await assert.rejects(svgLib.processSvg(Buffer.from('<!DOCTYPE svg>' + drawing), options));
  assert.equal(outputIntent('Create an editable SVG of a turtle').svg, true);
  assert.equal(outputIntent('Create an editable SVG of a turtle').kind, 'image');
  assert.equal(outputIntent('Review this SVG').kind, 'review');
});

test('organization routing, reviewer fallback, same bytes, SVG and usage in both provider paths', async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'vector-generation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const png = await sharp(Buffer.from(drawing)).png().toBuffer();
  const requests: { url: string; body?: Record<string, unknown> }[] = [];
  let status = 200;
  let repair = 0;
  let rejectSVG = false;
  const credentials = {
    resolveProviderCredentialForRequest: async (id: string) => ({ available: true, apiKey: 'dummy-' + id }),
  };
  const deps = {
    '../catalog': catalog,
    '@/lib/request-context': context,
    '@/lib/provider-credential': credentials,
    '../../db/compat/enabled-models': {
      getEnabledModel: async () => ({ providerId: 'openai', inputCostPer1M: 2, outputCostPer1M: 10 }),
    },
    fetch: async (url: string, opts: { body?: string; headers: Record<string, string> }) => {
      assert.ok(!url.includes('dummy'));
      const body = opts.body ? JSON.parse(opts.body) : undefined;
      requests.push({ url, body });
      const google = url.includes('googleapis.com');
      assert.equal(
        google ? opts.headers['x-goog-api-key'] : opts.headers.Authorization,
        google ? 'dummy-gemini' : 'Bearer dummy-openai',
      );
      const model = url.split('/').at(-1);
      if (!body)
        return Response.json(
          google
            ? { name: 'models/' + model, supportedGenerationMethods: ['generateContent'] }
            : { id: model },
        );
      if (status !== 200) return Response.json({ error: { code: 'unavailable' } }, { status });
      const raster = { inlineData: { data: png.toString('base64'), mimeType: 'image/png' } };
      const vector = {
        inlineData: {
          data: Buffer.from(
            rejectSVG
              ? '<svg><script/></svg>'
              : repair === 2
                ? drawing.replace('>API<', '>API Layer<')
                : drawing,
          ).toString('base64'),
          mimeType: 'image/svg+xml',
        },
      };
      return Response.json(
        google
          ? {
              candidates: [
                { content: { parts: body.generationConfig.imageConfig.task ? [raster, vector] : [raster] } },
              ],
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 1000,
                totalTokenCount: 1100,
                candidatesTokensDetails: [
                  { modality: 'IMAGE', tokenCount: 900 },
                  { modality: 'TEXT', tokenCount: 100 },
                ],
              },
            }
          : {
              data: [
                { b64_json: body.output_format === 'svg' ? vector.inlineData.data : raster.inlineData.data },
              ],
              ...(repair
                ? {
                    svg_usage: {
                      model: 'fixture-author',
                      input_tokens: 100,
                      output_tokens: 200,
                      reasoning_tokens: 20,
                      total_tokens: 300,
                    },
                  }
                : {}),
              usage: { input_tokens: 100, output_tokens: 1000, total_tokens: 1100 },
            },
      );
    },
  };
  const google = load<typeof import('./providers/gemini-imagen')>('image-gen/providers/gemini-imagen', deps);
  const openai = load<typeof import('./providers/openai')>('image-gen/providers/openai', deps);
  const db = new Map();
  const settings = load<typeof import('./settings')>('image-gen/settings', {
    './providers/openai': openai,
    './providers/gemini-imagen': google,
    '../db/compat/config': {
      getSetting: async (k: string) => db.get(k),
      setSetting: async (k: string, v: unknown) => db.set(k, structuredClone(v)),
    },
  });
  const previews: string[] = [];
  const media = load<typeof import('../artifact-review/media')>('artifact-review/media', {
    '../image-gen/delivery': delivery,
    '../request-context': context,
    './render': {},
    sharp,
    './agent': {
      review: (job: Job<import('./provider-factory').ImageBufferResult>) =>
        review(job, {
          policy: policySchema.parse({ reviewers: { image: 'named' }, backupPinned: true }),
          reviewer: {
            autoCorrect: true,
            resolve: async () => ({ id: 'named', maxInputTokens: 64000, maxOutputTokens: 4096 }),
            backup: async () => ({ id: 'global', maxInputTokens: 64000, maxOutputTokens: 4096 }),
            complete: async (m, payload) => {
              previews.push(payload.images[0]);
              if (m.id === 'named') throw Object.assign(Error('rate limit'), { status: 429 });
              if (repair === 1) {
                repair = 2;
                return {
                  content: JSON.stringify({
                    checkedPages: [1],
                    issues: ['API Layer label incomplete'],
                    edits: [{ op: 'regenerate', instruction: 'Write the full label API Layer' }],
                  }),
                  tokens_used: 100,
                };
              }
              if (repair === 2) {
                repair = 0;
                return {
                  content: JSON.stringify({
                    checkedPages: [1],
                    issues: [],
                    edits: [],
                    resolutions: [{ id: 1, evidence: 'Label reads API Layer.' }],
                  }),
                  tokens_used: 100,
                };
              }
              return {
                content: JSON.stringify({ checkedPages: [1], issues: [], edits: [] }),
                tokens_used: 100,
              };
            },
          },
        }),
    },
  });
  const usage: unknown[] = [],
    saved: string[] = [];
  const factory = load<typeof import('./provider-factory')>('image-gen/provider-factory', {
    fs,
    path,
    '../output-directory': { getOutputDirectory: () => dir },
    uuid: { v4: randomUUID },
    '@/lib/request-context': context,
    './catalog': catalog,
    './settings': settings,
    './providers/openai': openai,
    './providers/gemini-imagen': google,
    './svg': svgLib,
    '../token-logger': { recordTokenUsage: (row: unknown) => usage.push(row) },
    './image-processor': load('image-gen/image-processor', { sharp, '../disclaimer': {} }),
    '../disclaimer': { getDisclaimerConfigIfEnabled: async () => null },
    '../artifact-review/media': media,
    '@/lib/db/compat': {
      getToolConfigAsync: async () => ({ isEnabled: true, config: {} }),
      getThreadContext: async () => ({ exists: true }),
      addThreadOutput: async (...args: unknown[]) => ({ id: saved.push(String(args[6])) }),
    },
  });
  for (const [organizationId, provider] of [
    [11, 'gemini'],
    [12, 'openai'],
  ] as const) {
    const config = {
      ...structuredClone(factory.IMAGE_GEN_DEFAULTS),
      activeProvider: provider,
      defaultResolution: '2K' as const,
    };
    assert.ok((await settings.checkImageSettings(config)).success);
    await settings.saveImageSettings(organizationId, config, 'admin');
  }
  for (const organizationId of [12, 11])
    await context.runWithContextAsync({ organizationId, threadId: 'sample' }, async () => {
      for (const svg of [true, false]) {
        const before = requests.length;
        const result = await factory.generateImage({ prompt: 'API icon', svg });
        assert.ok(result.success, JSON.stringify(result.error));
        assert.equal(result.review?.reviewer, 'global');
        assert.equal(result.review?.backup, 'rate_limit');
        assert.equal(result.review?.image?.attempts, 1);
        assert.equal(result.review?.image?.tokens, 1100);
        assert.equal(previews.at(-1), previews.at(-2));
        assert.ok(previews.at(-1)!.length > 100);
        const bytes = fs.readFileSync(result.imageHint!.filepath);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), result.review?.digest);
        assert.equal(catalog.imageMime(bytes), svg ? 'image/svg+xml' : 'image/webp');
        assert.equal(requests.length, before + 1);
        const last = requests.at(-1)!;
        if (organizationId === 12) {
          assert.equal(last.url, 'https://api.openai.com/v1/images/generations');
          assert.equal(last.body!.model, 'gpt-image-2.6-flare');
          assert.equal(last.body!.output_format, svg ? 'svg' : 'png');
          assert.equal(last.body!.size, '2048x1152');
          assert.equal(result.review?.image?.outputEstimateUsd, 0.03);
          assert.equal(result.review?.image?.inputEstimateUsd, 0.0005);
          if (svg) assert.match(result.review!.image!.additionalCost!, /unknown/);
        } else {
          assert.ok(last.url.includes('googleapis.com'));
          if (svg) {
            assert.match(last.url, /gemini-nano-banana-3:generateContent/);
            assert.match(JSON.stringify(last.body), /SVG_LAYERING/);
            assert.equal(result.review?.image?.outputEstimateUsd, 0.02775);
          }
        }
      }
    });
  for (const model of Object.keys(catalog.models)) {
    const response = await google.generateWithGoogle(
      { prompt: 'sample', resolution: model === 'gemini-nano-banana-3' ? '8K' : '1K' },
      model,
      { aspectRatio: '16:9' },
    );
    assert.equal(response.model, model);
    assert.ok(requests.at(-1)!.url.endsWith('/' + model + ':generateContent'));
  }
  for (const model of Object.keys(catalog.openAIModels) as (keyof typeof catalog.openAIModels)[]) {
    for (const svg of [true, false]) {
      await openai.generateWithOpenAI(
        { prompt: 'sample', svg },
        { ...catalog.openAIDefaults, model, svgModel: 'fixture-author' },
      );
      const body = requests.at(-1)!.body!;
      assert.equal(body.model, model);
      assert.deepEqual(body.svg, svg ? { model: 'fixture-author' } : undefined);
    }
  }
  const inaccessible = load<typeof import('./providers/openai')>('image-gen/providers/openai', {
    ...deps,
    '@/lib/provider-credential': { resolveProviderCredentialForRequest: async () => ({ available: false }) },
  });
  const beforeDenied = requests.length;
  await assert.rejects(
    inaccessible.generateWithOpenAI({ prompt: 'denied' }, catalog.openAIDefaults),
    /credentials unavailable/,
  );
  assert.equal(requests.length, beforeDenied);
  assert.equal(usage.length, 4);
  assert.ok(!JSON.stringify(usage).includes('API icon'));
  await context.runWithContextAsync({ organizationId: 12, threadId: 'sample' }, async () => {
    for (status of [400, 403, 429, 503]) {
      const before = requests.length;
      const res = await factory.generateImage({ prompt: 'sample' });
      assert.equal(res.success, false);
      assert.equal(before + 1, requests.length);
      assert.ok(requests.at(-1)!.url.includes('openai.com'));
    }
    const before = requests.length;
    assert.equal((await factory.generateImageBuffer({ prompt: 'x', provider: 'gemini' })).success, false);
    assert.equal((await factory.generateImageBuffer({ prompt: 'x', resolution: '8K' })).success, false);
    assert.equal(requests.length, before);
  });
  assert.equal(saved.length, 4);
  status = 200;
  await context.runWithContextAsync({ organizationId: 12, threadId: 'sample' }, async () => {
    repair = 1;
    const result = await factory.generateImage({ prompt: 'API Layer', svg: true });
    assert.equal(result.review?.passed, true, JSON.stringify(result.review));
    assert.equal(result.review.image?.attempts, 2);
    assert.equal(result.review.image?.tokens, 2200);
    assert.equal(result.review.image?.outputEstimateUsd, 0.06);
    assert.equal(result.review.image?.inputEstimateUsd, 0.001);
    assert.notEqual(previews.at(-2), previews.at(-1));
    assert.equal(usage.length, 8);
    assert.equal(result.review.image?.svgTokens, 600);
    assert.equal(result.review.image?.svgEstimateUsd, 0.0044);
    const file = result.imageHint!.filepath;
    const api = load<typeof import('../../app/api/documents/[docId]/download/route')>(
      '../app/api/documents/[docId]/download/route',
      {
        fs,
        'next/server': { NextResponse: Response },
        '@/lib/auth': { getCurrentUser: async () => ({ id: 'owner' }) },
        '@/lib/users': { getUserId: async () => 123 },
        '@/lib/db/compat/threads': { userOwnsThread: async () => true },
        '@/lib/image-gen/catalog': catalog,
        '@/lib/docgen/document-generator': {
          getDocument: async () => ({
            threadId: 'sample',
            fileType: 'image',
            filepath: file,
            filename: path.basename(file),
          }),
          incrementDownloadCount: async () => {},
        },
      },
    );
    const response = await api.GET(
      { nextUrl: new URL('https://example.invalid' + result.imageHint!.url) } as Parameters<
        typeof api.GET
      >[0],
      { params: Promise.resolve({ docId: '5' }) },
    );
    assert.equal(response.headers.get('content-type'), 'image/svg+xml');
    assert.match(response.headers.get('content-disposition')!, /attachment.*\.svg/);
    assert.match(response.headers.get('content-security-policy')!, /sandbox/);
    assert.match(await response.text(), />API Layer<\/text>/);
    rejectSVG = true;
    assert.equal((await factory.generateImage({ prompt: 'invalid', svg: true })).success, false);
    assert.equal(usage.length, 9);
    assert.equal(saved.length, 5);
  });
  assert.equal(catalog.getGoogleCost('gemini-nano-banana-3', '8K'), 0.3402);
  assert.equal(catalog.getGoogleCost('gemini-3.1-flash-lite-image', '2K'), undefined);
  for (const r of ['1K', '2K', '4K'] as const)
    for (const ratio of catalog.ratios) {
      const [w, h] = catalog.openAISize(r, ratio)!.split('x').map(Number);
      assert.ok(
        w * h >= 655360 && w * h <= 8294400 && w % 16 === 0 && h % 16 === 0 && Math.max(w, h) <= 3840,
      );
    }
});

test('admin saves provider and SVG per organization, checks model access and rejects invalid routes', async () => {
  let org = 7,
    admin = true,
    listed = true;
  const scopes: number[] = [];
  const store = new Map<string, unknown>();
  const settings = load<typeof import('./settings')>('image-gen/settings', {
    '../db/compat/config': {
      getSetting: async (k: string) => store.get(k),
      setSetting: async (k: string, v: unknown) => store.set(k, structuredClone(v)),
    },
    './providers/openai': {
      testOpenAIConnection: async () => {
        scopes.push(context.getRequestContext().organizationId!);
        return { success: listed, message: 'test' };
      },
    },
    './providers/gemini-imagen': { testGeminiConnection: async () => ({ success: true }) },
  });
  const legacy = {
    activeProvider: 'gemini',
    providers: {
      gemini: {
        enabled: true,
        defaultModel: 'gemini-3.1-flash-image-preview',
        proModel: 'gemini-3-pro-image-preview',
        aspectRatio: '16:9',
      },
    },
    defaultResolution: '1K',
  };
  const { imageGenTool } = load<typeof import('../tools/image-gen')>('tools/image-gen', {
    '../image-gen/catalog': catalog,
    '../image-gen/settings': settings,
    '../image-gen/provider-factory': { IMAGE_GEN_DEFAULTS: legacy },
    '../tools': { numInRange: () => true },
    '../artifact-review/turn': {},
  });
  const api = load<typeof import('../../app/api/admin/tools/[toolName]/route')>(
    '../app/api/admin/tools/[toolName]/route',
    {
      'next/server': { NextResponse: Response },
      '@/lib/browser/settings': {},
      '@/lib/auth': { getCurrentUser: async () => ({ email: 'admin@example.test', isAdmin: admin }) },
      '@/lib/tools': {
        initializeTools: () => {},
        getTool: () => imageGenTool,
        validateToolConfig: (_: unknown, c: Record<string, unknown>) => imageGenTool.validateConfig!(c),
      },
      '@/lib/db/compat/tool-config': {
        getToolConfig: async () => ({ isEnabled: true, config: legacy }),
        getToolConfigAuditHistory: async () => [],
        TOOL_DEFAULTS: {},
      },
      '@/lib/legacy-writes': {},
      '@/lib/mcp/mcp-tools': {},
      '@/lib/mcp/config': {},
      '@/lib/db/compat': {},
      '@/lib/redis': {},
      '@/lib/org-membership': { resolveUserOrganizationId: async () => org },
      '@/lib/request-context': context,
      '@/lib/image-gen/settings': settings,
    },
  );
  const params = { params: Promise.resolve({ toolName: 'image_gen' }) };
  const read = async () => (await (await api.GET({} as Parameters<typeof api.GET>[0], params)).json()).config;
  const write = async (config: unknown) =>
    (await api.PATCH({ json: async () => ({ config }) } as Parameters<typeof api.PATCH>[0], params)).status;
  const choice = {
    activeProvider: 'openai',
    providers: {
      ...legacy.providers,
      openai: { ...catalog.openAIDefaults, model: 'gpt-image-2.6-sunburst' },
    },
    defaultSvg: true,
  };
  assert.equal(await write(choice), 200);
  assert.deepEqual(scopes, [7]);
  const saved = await read();
  assert.equal(saved.providers.openai.model, 'gpt-image-2.6-sunburst');
  assert.equal(saved.defaultSvg, true);
  assert.equal(await write({ defaultResolution: '8K' }), 400);
  assert.equal(await write({ activeProvider: 'other' }), 400);
  assert.equal(await write({ providers: { openai: { ...catalog.openAIDefaults, model: 'retired' } } }), 400);
  assert.deepEqual(await read(), saved);
  org = 8;
  assert.deepEqual(await read(), legacy);
  listed = false;
  assert.equal(await write(choice), 400);
  assert.deepEqual(await read(), legacy);
  admin = false;
  assert.equal(await write(choice), 403);
  assert.deepEqual(scopes, [7, 8]);
});
