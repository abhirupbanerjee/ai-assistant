import { wrapPage } from '../site-gen/renderer/assembler';
import { THEME_IDS } from '../site-gen/themes/registry';
import type { ThemeId } from '../tools/site-gen';
import { LIMITS, SiteError, type SiteFiles } from './policy';

/** Reuse site_gen's themed shell/navigation while accepting actual LLM-authored content. */
export function assembleHostedPages(name: string, theme: string, input: unknown): SiteFiles {
  if (!(THEME_IDS as readonly string[]).includes(theme) || !Array.isArray(input) || !input.length || input.length > LIMITS.pages) throw new SiteError('INVALID_THEMED_PAGES');
  const pages = input.map(p => {
    if (!p || typeof p.slug !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(p.slug) || typeof p.title !== 'string' || p.title.length > 100 || typeof p.content !== 'string' || p.content.length > LIMITS.bytes) throw new SiteError('INVALID_PAGE');
    return { slug: p.slug as string, title: p.title as string, content: p.content as string, isActive: false };
  });
  if (!pages.some(p => p.slug === 'index') || new Set(pages.map(p => p.slug)).size !== pages.length) throw new SiteError('UNIQUE_PAGES_AND_INDEX_REQUIRED');
  return Object.fromEntries(pages.map((page, i) => [`${page.slug}.html`, wrapPage(page.content, page.title, { siteName: name, themeId: theme as ThemeId, themeName: theme, pages }, i)]));
}
