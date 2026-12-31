import type { TextComparison } from './definition';
import { BrowserPolicyError, privateHost } from '../browser/routing';

// The worker has its own Docker build context. Keep this positive list in
// sync with services/browser-worker/src/public-read.ts (see parity tests).
export function navigationQuery(search: string) {
  const keys = new Set<string>();
  return (
    !search ||
    search
      .slice(1)
      .split('&')
      .every((part) => {
        const match = /^(tab|category|lang|page)=([a-zA-Z0-9_-]{1,64})$/.exec(part);
        if (!match || keys.has(match[1])) return false;
        keys.add(match[1]);
        return match[1] !== 'page' || /^\d{1,6}$/.test(match[2]);
      })
  );
}

export function champUrl(value: unknown) {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value) || /[@\\\s\x00-\x1f]/.test(value))
    throw new BrowserPolicyError('Use a public HTTPS link without credentials or spaces.');
  if (value.includes('#')) throw new BrowserPolicyError('Remove the # fragment to check the underlying page.');
  if (value.length > 1024) throw new BrowserPolicyError('Shorten the URL to 1,024 characters.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserPolicyError('Check the spelling of this URL.');
  }
  if (
    url.href.length > 1024 ||
    url.port ||
    url.username ||
    url.password ||
    privateHost(url.hostname) ||
    url.hostname.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname)
  )
    throw new BrowserPolicyError('Use a public HTTPS host without credentials or a custom port.');
  if (!navigationQuery(url.search) || value.endsWith('?'))
    throw new BrowserPolicyError(
      'Only tab, category, lang and numeric page are supported once each. Use letters, digits, hyphens or underscores. Never paste sign-in links.',
    );
  return url.href;
}

export function bonfirePortal(url: string) {
  return /^https:\/\/bahamas\.bonfirehub\.com\/portal\/?(?:\?tab=openOpportunities)?$/.test(url);
}

export const tciPortal = 'https://www.gov.tc/publicservice/government-tenders';
export type Reader = 'text' | 'linked' | 'tci' | 'static' | 'bonfire' | 'rendered';
export function readerFor(url: string, mode: string, render?: boolean, bonfire = true): Reader {
  if (mode !== 'research') return 'static';
  if (url === tciPortal) return 'tci';
  if (bonfire && bonfirePortal(url)) return 'bonfire';
  return render ? 'rendered' : 'text';
}

export function textCoverage({ characters, matches }: TextComparison) {
  const scope =
    matches === null ? 'Full visible text' : matches + (matches === 1 ? ' phrase match' : ' phrase matches');
  return scope + ' · ' + characters.toLocaleString('en-US') + ' characters scanned';
}

export function unwrapMarkdown(text: string) {
  return text.replace(/\[[^\]\n]*\]\((https?:\/\/[^\s<>]+?)\)(?=[\s,.;"'”’]|$)/gi, '$1');
}

// Paste assistance only. The server validates the resulting URL independently.
export function pastedPages(text: string) {
  const parts = unwrapMarkdown(text)
    .trim()
    .split(/[\s]+|[,;](?=["'<“‘]?(?:https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}\/))/i)
    .filter(Boolean);
  const urls = new Set<string>();
  const errors: string[] = [];
  const notes = new Set<string>();
  let fragment = false;
  for (const [i, raw] of parts.entries()) {
    let value = raw.replace(/^["'<“‘]+|["'>”’,;]+$/g, '');
    if (/^[\w.-]+\.[a-z]{2,}(?:[/?#]|$)/i.test(value)) {
      value = 'https://' + value;
      notes.add('Added HTTPS.');
    }
    if (value.includes('#')) fragment = true;
    // Never rewrite an unknown key or decode a query into another parameter.
    const q = value.indexOf('?');
    if (q >= 0 && !value.includes('#')) {
      const fields = value.slice(q + 1).split('&');
      const kept = fields.filter((p) => !/^(?:utm_[a-z0-9_]+|fbclid|gclid)=/i.test(p));
      if (kept.length !== fields.length) {
        value = value.slice(0, q) + (kept.length ? '?' + kept.join('&') : '');
        notes.add('Removed tracking parameters.');
      }
    }
    try {
      const url = champUrl(value);
      if (urls.has(url)) notes.add('Removed duplicate links.');
      urls.add(url);
    } catch (e) {
      errors.push('Link ' + (i + 1) + ' — ' + (e as Error).message);
    }
  }
  if (urls.size > 10) errors.push('Choose up to 10 distinct pages.');
  return { urls: [...urls], errors, notes: [...notes], fragment };
}
