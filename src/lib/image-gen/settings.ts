import { getSetting, setSetting } from '../db/compat/config';
import type { ImageGenConfig } from '@/types/image-gen';
import { testGeminiConnection } from './providers/gemini-imagen';
import { testOpenAIConnection } from './providers/openai';

function key(org?: number | null) {
  return `image-config-${org ?? 'default'}` as const;
}
// Tool availability stays global. Routing is scoped to the administrator's
// organization and inherits the old tool configuration until explicitly saved.
export async function imageSettings(org: number | null | undefined, legacy: Record<string, unknown>) {
  return (await getSetting<Record<string, unknown>>(key(org))) ?? legacy;
}
export async function saveImageSettings(
  org: number | null | undefined,
  config: Record<string, unknown>,
  actor: string,
) {
  await setSetting(key(org), config, actor);
}
export async function checkImageSettings(config: ImageGenConfig) {
  if (config.activeProvider === 'openai' && config.providers?.openai)
    return testOpenAIConnection(config.providers.openai);
  if (config.activeProvider === 'gemini' && config.providers?.gemini?.enabled) {
    const gemini = config.providers.gemini;
    const check = await testGeminiConnection(gemini);
    if (
      check.success &&
      config.defaultSvg &&
      ![gemini.defaultModel, gemini.proModel].includes('gemini-nano-banana-3')
    )
      return testGeminiConnection({ defaultModel: 'gemini-nano-banana-3', proModel: 'gemini-nano-banana-3' });
    return check;
  }
  return { success: false, message: 'Choose and enable an image provider first.' };
}
