import { wrapPage } from '../site-gen/renderer/assembler';
import { THEME_IDS } from '../site-gen/themes/registry';
import type { ThemeId } from '../tools/site-gen';
import { LIMITS, SiteError, type SiteFiles } from './policy';

// Titles and project names are text, not authored markup.
const label = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Inspect markup without rewriting it. Consume quoted attributes, comments and raw
// text as units: e.g. JS can legitimately contain a string with '<main>' in it.
function checkStructure(html: string, fragment: boolean) {
  if (html.length > LIMITS.bytes) throw new SiteError('BUILD_QUOTA_EXCEEDED', 413);
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)(!?[\w:-]+)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const counts = new Map<string, number>();
  for (let m; (m = tags.exec(html));) {
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (fragment && ['!doctype','html','head','body','nav','main'].includes(tag)) throw new SiteError('PAGES_REQUIRE_BODY_FRAGMENTS_WITHOUT_SHELL_USE_FILES_FOR_DOCUMENTS');
    if (m[1]) continue;
    const role = Array.from(m[3].matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)).find(a => a[1].toLowerCase() === 'role');
    const landmark = (role?.[2] ?? role?.[3] ?? role?.[4])?.toLowerCase();
    const key = landmark === 'navigation' ? 'nav' : landmark === 'main' ? 'main' : tag;
    if (fragment && ['main','nav'].includes(key)) throw new SiteError('PAGES_USE_THE_PLATFORM_MAIN_AND_NAVIGATION');
    counts.set(key, (counts.get(key) || 0) + 1);
    if (['script','style','textarea','title'].includes(tag)) {
      const end = new RegExp(`</${tag}\\s*>`, 'ig'); end.lastIndex = tags.lastIndex;
      if (!end.exec(html)) throw new SiteError('CLOSE_RAW_TEXT_ELEMENT_BEFORE_BUILDING');
      tags.lastIndex = end.lastIndex;
    }
  }
  if (!fragment && (['html','body','nav','main'].some(t => counts.get(t) !== 1) || ['head','!doctype'].some(t => (counts.get(t) || 0) > 1))) {
    throw new SiteError('FILES_REQUIRE_ONE_DOCUMENT_ONE_NAV_AND_ONE_MAIN_PER_PAGE');
  }
}

/** Both owner and tool builds enter here, before allocating an immutable revision. */
export function prepareHostedBuild(name: string, input: unknown) {
  if (!input || typeof input !== 'object') throw new SiteError('INVALID_BUILD');
  const { pages, theme, ...build } = input as Record<string, unknown>;
  if (pages !== undefined) {
    if ('files' in build) throw new SiteError('CHOOSE_PAGES_OR_FILES_NOT_BOTH');
    return { ...build, files: assembleHostedPages(name, String(theme ?? 'company'), pages) };
  }
  if (theme !== undefined) throw new SiteError('THEME_REQUIRES_PAGES_USE_FILES_WITHOUT_THEME');
  if (build.files && typeof build.files === 'object') {
    for (const [path, content] of Object.entries(build.files)) {
      if (path.endsWith('.html') && typeof content === 'string') checkStructure(content, false);
    }
  }
  return build;
}

/** Reuse site_gen's themed shell/navigation while accepting actual LLM-authored content. */
export function assembleHostedPages(name: string, theme: string, input: unknown): SiteFiles {
  if (!(THEME_IDS as readonly string[]).includes(theme) || !Array.isArray(input) || !input.length || input.length > LIMITS.pages) throw new SiteError('INVALID_THEMED_PAGES');
  const pages = input.map(p => {
    if (!p || typeof p.slug !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(p.slug) || typeof p.title !== 'string' || p.title.length > 100 || typeof p.content !== 'string' || p.content.length > LIMITS.bytes) throw new SiteError('INVALID_PAGE');
    checkStructure(p.content, true);
    return { slug: p.slug as string, title: label(p.title), content: p.content as string, isActive: false };
  });
  if (!pages.some(p => p.slug === 'index') || new Set(pages.map(p => p.slug)).size !== pages.length) throw new SiteError('UNIQUE_PAGES_AND_INDEX_REQUIRED');
  return Object.fromEntries(pages.map((page, i) => [`${page.slug}.html`, wrapPage(page.content, page.title, { siteName: label(name), themeId: theme as ThemeId, themeName: theme, pages, localFontsOnly: true }, i)]));
}
