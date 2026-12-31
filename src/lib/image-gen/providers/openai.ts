import { resolveProviderCredentialForRequest } from '@/lib/provider-credential';
import { getRequestContext } from '@/lib/request-context';
import type { ImageGenToolArgs, OpenAIImageConfig } from '@/types/image-gen';
import { validOpenAI, openAISize, imageMime } from '../catalog';

async function request(path: string, body?: object) {
  const credential = await resolveProviderCredentialForRequest('openai');
  if (!credential.available || !credential.apiKey) throw Error('OpenAI image credentials unavailable.');
  const base = (credential.apiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
  if (base !== 'https://api.openai.com/v1' && base !== 'https://api.openai.com')
    throw Error('OpenAI images require the official OpenAI endpoint.');
  const stop = getRequestContext().generation?.signal;
  const timeout = AbortSignal.timeout(body ? 300000 : 15000);
  const result = await fetch('https://api.openai.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: stop ? AbortSignal.any([stop, timeout]) : timeout,
    headers: { Authorization: 'Bearer ' + credential.apiKey, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!result.ok) {
    const code = await result
      .json()
      .then((data) => data?.error?.code)
      .catch(() => undefined);
    if (code === 'moderation_blocked' || code === 'content_policy_violation')
      throw Error('OpenAI declined the image under its content policy.');
    throw Error(
      result.status === 429
        ? 'OpenAI image rate limit reached.'
        : 'OpenAI image request failed (HTTP ' + result.status + '). Check project and model access.',
    );
  }
  return result.json();
}

export async function testOpenAIConnection(config: OpenAIImageConfig) {
  const start = Date.now();
  try {
    if (!validOpenAI(config) || (await request('models/' + config.model)).id !== config.model) throw Error();
    if (config.svgModel && (await request('models/' + config.svgModel)).id !== config.svgModel) throw Error();
    return {
      success: true,
      latency: Date.now() - start,
      message: 'Selected OpenAI model listed. Generation and SVG access require a separate live test.',
    };
  } catch {
    return {
      success: false,
      message: 'Could not verify the OpenAI image model. Check the project, credentials and endpoint.',
    };
  }
}

export async function generateWithOpenAI(args: ImageGenToolArgs, config: OpenAIImageConfig) {
  if (!validOpenAI(config)) throw Error('Unsupported image configuration for OpenAI.');
  const { model, quality, complexity } = config;
  const resolution = args.resolution ?? '1K';
  const aspectRatio = args.aspectRatio ?? config.aspectRatio;
  const size = openAISize(resolution, aspectRatio);
  if (!size) throw Error('Unsupported image resolution or aspect ratio for OpenAI.');
  const response = await request('images/generations', {
    model,
    prompt: args.prompt,
    n: 1,
    size,
    quality,
    complexity,
    output_format: args.svg ? 'svg' : 'png',
    ...(args.svg && config.svgModel ? { svg: { model: config.svgModel } } : {}),
  });
  const u = response.usage;
  const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined);
  const input = count(u?.input_tokens);
  const output = count(u?.output_tokens);
  const usage = {
    promptTokenCount: input,
    candidatesTokenCount: output,
    totalTokenCount: count(u?.total_tokens),
  };
  const author = args.svg ? response.svg_usage : undefined;
  let svgUsage;
  if (typeof author?.model === 'string' && /^[\w.-]{1,128}$/.test(author.model)) {
    const inputTokens = count(author.input_tokens),
      outputTokens = count(author.output_tokens);
    const total = count(author.total_tokens);
    let estimateUsd: number | undefined;
    try {
      const { getEnabledModel } = await import('../../db/compat/enabled-models');
      const row = await getEnabledModel(author.model);
      if (
        row?.providerId === 'openai' &&
        row.inputCostPer1M != null &&
        row.outputCostPer1M != null &&
        inputTokens != null &&
        outputTokens != null &&
        inputTokens + outputTokens === total
      ) {
        estimateUsd = (inputTokens * row.inputCostPer1M + outputTokens * row.outputCostPer1M) / 1e6;
      }
    } catch {
      /* Catalog misses cannot invalidate an otherwise deliverable image. */
    }
    svgUsage = {
      model: author.model,
      inputTokens,
      outputTokens,
      total,
      reasoning: count(author.reasoning_tokens),
      estimateUsd,
    };
  }
  const diagnostics = {
    requestedModel: model,
    model,
    modelVersion: typeof response.model === 'string' ? response.model : undefined,
    usage,
    aspectRatio,
    resolution,
    style: args.style,
    quality,
    complexity,
    size,
    inputEstimateUsd: input == null ? undefined : (input * 5) / 1e6,
    outputEstimateUsd: output == null ? undefined : (output * 30) / 1e6,
    ...(svgUsage ? { svgUsage } : {}),
    ...(args.svg && svgUsage?.estimateUsd == null ? { additionalCost: 'SVG authoring cost unknown' } : {}),
  };
  const data = response.data;
  if (!Array.isArray(data) || data.length !== 1 || typeof data[0]?.b64_json !== 'string' || !data[0].b64_json)
    throw Object.assign(Error('OpenAI returned no single image.'), { diagnostics });
  const buffer = Buffer.from(data[0].b64_json, 'base64');
  if (!args.svg && imageMime(buffer) !== 'image/png')
    throw Object.assign(Error('Invalid OpenAI PNG.'), { diagnostics });
  return { buffer, model, diagnostics };
}
