import type { Resolution, OpenAIImageConfig, AspectRatio } from '@/types/image-gen';

export const models = {
  'gemini-3.1-flash-image': 'Nano Banana 2',
  'gemini-3-pro-image': 'Nano Banana Pro',
  'gemini-nano-banana-3': 'Nano Banana 3',
  'gemini-nano-banana-2.1': 'Nano Banana 2.1',
  'gemini-3.1-flash-lite-image': 'Nano Banana 2 Lite',
};
export type ImageModel = keyof typeof models;
export function resolveImageModel(id: string): ImageModel | undefined {
  const name =
    id === 'gemini-3.1-flash-image-preview' || id === 'imagen-4.0-fast-generate-001'
      ? 'gemini-3.1-flash-image'
      : ['gemini-3-pro-image-preview', 'imagen-4.0-generate-001', 'imagen-4.0-ultra-generate-001'].includes(
            id,
          )
        ? 'gemini-3-pro-image'
        : id;
  return Object.hasOwn(models, name) ? (name as ImageModel) : undefined;
}
// Standard output estimate only. Unknown pricing is never a zero charge.
const prices: Record<ImageModel, Partial<Record<Resolution, number>>> = {
  'gemini-3.1-flash-image': { '512': 0.045, '1K': 0.067, '2K': 0.101, '4K': 0.151 },
  'gemini-3-pro-image': { '1K': 0.134, '2K': 0.134, '4K': 0.24 },
  'gemini-nano-banana-3': { '1K': 0.0336, '2K': 0.0504, '4K': 0.113, '8K': 0.3402 },
  'gemini-nano-banana-2.1': { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 },
  'gemini-3.1-flash-lite-image': { '1K': 0.0336 },
};
export function getGoogleCost(model: string, resolution: Resolution = '1K') {
  const id = resolveImageModel(model);
  return id ? prices[id][resolution] : undefined;
}
export const openAIModels = {
  'gpt-image-2.6-flare': 'GPT Image 2.6 Flare',
  'gpt-image-2.6-sunburst': 'GPT Image 2.6 Sunburst',
};
export const openAIDefaults: OpenAIImageConfig = {
  model: 'gpt-image-2.6-flare',
  quality: 'medium',
  complexity: 'high',
  aspectRatio: '16:9',
};
export const qualities = ['low', 'medium', 'high', 'xhigh', 'max', 'auto'];
export const complexities = ['low', 'medium', 'high'];
export const ratios: AspectRatio[] = ['1:1', '16:9', '9:16', '4:3', '3:4'];
export function validOpenAI(c: OpenAIImageConfig | undefined): c is OpenAIImageConfig {
  return (
    !!c &&
    Object.hasOwn(openAIModels, c.model) &&
    typeof c.model === 'string' &&
    (c.svgModel === undefined ||
      c.svgModel === '' ||
      (typeof c.svgModel === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(c.svgModel))) &&
    qualities.includes(c.quality) &&
    complexities.includes(c.complexity) &&
    ratios.includes(c.aspectRatio)
  );
}
// Multiples of 16 within the Images API pixel limits, preserving aspect ratio.
export function openAISize(r: Resolution, ratio: AspectRatio) {
  const sizes = {
    '1K': ['1024x1024', '1280x720', '1088x816'],
    '2K': ['2048x2048', '2048x1152', '2048x1536'],
    '4K': ['2880x2880', '3840x2160', '3264x2448'],
  };
  if (!(r === '1K' || r === '2K' || r === '4K') || !ratios.includes(ratio)) return;
  const [square, wide, classic] = sizes[r];
  if (ratio === '1:1') return square;
  const size = ratio === '16:9' || ratio === '9:16' ? wide : classic;
  return ratio === '9:16' || ratio === '3:4' ? size.split('x').reverse().join('x') : size;
}
export function imageMime(bytes: Buffer) {
  if (bytes.subarray(0, 5).toString('utf8') === '<svg ') return 'image/svg+xml';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
}
