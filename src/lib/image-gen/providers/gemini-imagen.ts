import type { GeminiProviderConfig, ImageGenToolArgs, GeminiResponse } from '@/types/image-gen';
import { resolveProviderCredentialForRequest } from '@/lib/provider-credential';
import { getRequestContext } from '@/lib/request-context';
import { getGoogleCost, imageMime, resolveImageModel } from '../catalog';

const base = 'https://generativelanguage.googleapis.com/v1beta/models/';
async function google(path: string, body?: object, svg = false) {
  const cred = await resolveProviderCredentialForRequest('gemini');
  if (!cred.available || !cred.apiKey) throw Error('Google image credentials unavailable.');
  const stop = getRequestContext().generation?.signal;
  const timeout = AbortSignal.timeout(svg ? 300000 : body ? 120000 : 15000);
  const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    signal,
    redirect: 'error',
    headers: { 'x-goog-api-key': cred.apiKey, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!r.ok)
    throw Error(
      r.status === 429
        ? 'Google image rate limit reached.'
        : 'Google image request failed (HTTP ' + r.status + '). Check model access and configuration.',
    );
  return r.json();
}
export async function generateWithGoogle(
  args: ImageGenToolArgs,
  requestedModel: string,
  config: Pick<GeminiProviderConfig, 'aspectRatio'>,
) {
  const model = resolveImageModel(requestedModel);
  const resolution = args.resolution ?? '1K';
  if (!model || getGoogleCost(model, resolution) == null)
    throw Error('Unsupported image model or resolution.');
  if (args.svg && model !== 'gemini-nano-banana-3')
    throw Error('Unsupported image model for SVG. Select Nano Banana 3.');
  const aspectRatio = args.aspectRatio ?? config.aspectRatio;
  const response: GeminiResponse & { modelVersion?: string; usageMetadata?: Record<string, unknown> } =
    await google(
      model + ':generateContent',
      {
        contents: [{ parts: [{ text: args.prompt }] }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: { imageSize: resolution, aspectRatio, ...(args.svg ? { task: 'SVG_LAYERING' } : {}) },
        },
      },
      args.svg,
    );
  const images =
    response.candidates?.[0]?.content?.parts?.filter(
      (p) =>
        p.inlineData?.data &&
        (args.svg ? p.inlineData.mimeType === 'image/svg+xml' : p.inlineData.mimeType !== 'image/svg+xml') &&
        !('thought' in p && p.thought),
    ) ?? [];
  const image = images[0]?.inlineData;
  const usage = Object.fromEntries(
    Object.entries(response.usageMetadata ?? {}).filter(
      ([k, v]) => /TokenCount$/.test(k) && typeof v === 'number',
    ),
  );
  const [inputRate, textRate, imageRate] =
    model === 'gemini-3-pro-image'
      ? [2, 12, 120]
      : model === 'gemini-3.1-flash-image'
        ? [0.5, 3, 60]
        : model === 'gemini-3.1-flash-lite-image'
          ? [0.25, 1.5, 30]
          : [1.5, 7.5, 30];
  const details = (response.usageMetadata?.candidatesTokensDetails ?? []) as {
    modality: string;
    tokenCount: number;
  }[];
  const output =
    Array.isArray(details) &&
    details.length &&
    details.every((d) => ['IMAGE', 'TEXT'].includes(d.modality) && Number.isFinite(d.tokenCount))
      ? details.reduce((s, d) => s + d.tokenCount * (d.modality === 'IMAGE' ? imageRate : textRate), 0) / 1e6
      : undefined;
  const input = usage.promptTokenCount;
  const thoughts = usage.thoughtsTokenCount;
  const diagnostics = {
    requestedModel,
    model,
    modelVersion: response.modelVersion,
    usage,
    aspectRatio,
    resolution,
    style: args.style,
    inputEstimateUsd: typeof input === 'number' ? (input * inputRate) / 1e6 : undefined,
    outputEstimateUsd:
      output == null
        ? args.svg
          ? undefined
          : getGoogleCost(model, resolution)
        : output + (typeof thoughts === 'number' ? (thoughts * textRate) / 1e6 : 0),
    ...(output == null
      ? { additionalCost: args.svg ? 'SVG token breakdown unknown' : 'Text and reasoning excluded' }
      : {}),
  };
  if (images.length !== 1 || !image)
    throw Object.assign(Error('Google returned no single image. Check the brief and provider policy.'), {
      diagnostics: { ...diagnostics, outputEstimateUsd: output },
    });
  const buffer = Buffer.from(image.data, 'base64');
  if (
    !args.svg &&
    (!imageMime(buffer) || imageMime(buffer) === 'image/svg+xml' || imageMime(buffer) !== image.mimeType)
  )
    throw Object.assign(Error('Invalid Google image or MIME type.'), { diagnostics });
  return { buffer, model, diagnostics };
}

export async function testGeminiConnection(config: Pick<GeminiProviderConfig, 'defaultModel' | 'proModel'>) {
  const start = Date.now();
  try {
    for (const requested of new Set([config.defaultModel, config.proModel])) {
      const id = resolveImageModel(requested);
      if (!id) throw Error('Unsupported Google image model.');
      // GET the exact model to avoid treating a text model or a partial list as proof.
      const item = await google(id);
      if (item.name !== 'models/' + id || !item.supportedGenerationMethods?.includes('generateContent'))
        throw Error('The selected image model or method is unavailable.');
    }
    return {
      success: true,
      message: 'Selected Gemini image models listed with generateContent. No image was generated.',
      latency: Date.now() - start,
    };
  } catch {
    return {
      success: false,
      message: 'Could not verify selected Google image models. Check credentials and project access.',
      latency: Date.now() - start,
    };
  }
}
