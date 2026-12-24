import type { ExtractResult } from './tavily';

// Focus is local to the request. Do not send the user's whole message to
// the provider or include it in evidence, log entries or saved sources.
const generic = new Set('about after basic before details does domain example extract first from full give have into name page provide query request source text that their this what when where which with would'.split(' '));

function terms(query: string) {
  return [...new Set(query.toLowerCase().match(/\.[a-z]{2,}|[\p{L}\d]{4,}/gu))]
    .filter(term => !generic.has(term)).slice(0, 24);
}

function matches(text: string, words: string[]) {
  const lower = text.toLowerCase();
  return words.filter(word => lower.includes(word)).length;
}

function insufficient(content: string, query: string) {
  const text = content.replace(/\[([^\]\n]*)\]\([^\s)]*\)/g, '$1').trim();
  if (text.length < 120 || !text.split('\n').some(line => line.trim().length > 45 && !/^\s*#/.test(line))) return true;
  if (/\b(?:title|heading)\b/i.test(query) && !/^\s*#\s+\S/im.test(text)) return true;
  // A navigation link to an abstract or a running footer is not the abstract.
  if (/\babstract\b/i.test(query) && !/(?:^|\n)\s*#*\s*abstract\s*:?\s+\w[^\n]{20}/i.test(text)) return true;
  const words = terms(query);
  const lower = text.toLowerCase();
  if (words.some(word => (word.startsWith('.') || word === 'localhost') && !lower.includes(word))) return true;
  return words.length > 0 && matches(text, words) < Math.ceil(words.length / 2);
}

// Keep the full source available to read_web_evidence. Show the most relevant
// window immediately, including the opening for bibliographic questions.
export function focusedPassage(content: string, query: string, size: number, extract = true) {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (clean.length <= size) return clean;
  const words = extract ? terms(query) : [...new Set(query.toLowerCase().match(/[\p{L}\d]{4,}/gu))];
  const header = extract && /\b(?:title|abstract|heading)\b/i.test(query);
  let start = 0;
  let best = -1;
  for (let i = 0; i < clean.length; i += Math.floor(size / 2)) {
    const sample = clean.slice(i, i + size);
    const literal = words.some(word => word.startsWith('.') && sample.toLowerCase().includes(word));
    const score = matches(sample, words) + (literal ? words.length : 0) + (header && !i ? 2 : 0);
    if (score > best) {
      start = i;
      best = score;
    }
  }
  return (start ? '…' : '') + clean.slice(start, start + size) + (start + size < clean.length ? '…' : '');
}

// The RFC Editor publishes the same document in plain text. Some HTML
// responses contain just the table of contents even without a chunk query.
// Do not rewrite any other host, path, query string or fragment.
function fullTextUrl(url: string) {
  return url.replace(/^(https:\/\/www\.rfc-editor\.org\/rfc\/rfc\d{1,6})\.html$/, '$1.txt');
}

type FetchPages = (urls: string[]) => Promise<ExtractResult[]>;
type Group = {
  pending: Set<Promise<ExtractResult[]>>;
  requested: Set<string>;
  retry?: Promise<ExtractResult[]>;
};

// One instance per ResearchTurn. Collect compatible concurrent first passes
// before spending the shared extra attempt. Ignore URLs invented by a response.
export class FullTextRecovery {
  private readonly groups = new Map<string, Group>();

  async run(
    scope: string, urls: string[], query: string, first: FetchPages, full: FetchPages,
    reserve: () => boolean, exactOnly: boolean, alreadyFull: boolean,
  ) {
    const target = exactOnly ? (url: string) => url : fullTextUrl;
    const group: Group = this.groups.get(scope) ?? { pending: new Set(), requested: new Set() };
    this.groups.set(scope, group);
    const weak = new Set<string>();
    const primary = first(urls).then(rows => {
      for (const row of rows) {
        if (!urls.includes(row.url)) continue;
        if (!row.success && row.error !== 'No content extracted' && row.error !== 'No response from extraction service') continue;
        // Never send the same full request twice. An official plain-text
        // edition can still supply text absent from an unfiltered HTML page.
        if (alreadyFull && target(row.url) === row.url) continue;
        // Short RFC HTML stubs can match most query words in the title
        // without containing even the first numbered section.
        const stub = target(row.url) !== row.url && (row.content?.length ?? 0) < 1000;
        if (stub || (query && insufficient(row.content ?? '', query))) {
          weak.add(row.url);
          if (!group.retry && group.requested.size < 5) group.requested.add(row.url);
        }
      }
      return rows;
    });
    group.pending.add(primary);
    let rows: ExtractResult[];
    try {
      rows = await primary;
    } finally {
      group.pending.delete(primary);
    }
    if (!weak.size) return rows;
    // Wait only for primary fetches, never for another caller's retry.
    await Promise.allSettled([...group.pending]);
    if (!group.retry) {
      if (!reserve()) return rows;
      group.retry = full([...new Set([...group.requested].map(target))]).catch(() => []);
    }
    const recovered = await group.retry;
    return rows.map(row => {
      if (!weak.has(row.url) || !group.requested.has(row.url)) return row;
      const replacement = recovered.find(r => r.url === target(row.url) && r.success && r.content?.trim());
      if (!replacement?.content) return { ...row, recovery: 'failed' as const };
      const words = terms(query);
      const previous = row.content ?? '';
      if (previous && (matches(replacement.content, words) < matches(previous, words) ||
          (replacement.content.length <= previous.length && insufficient(replacement.content, query)))) {
        return { ...row, recovery: 'kept_original' as const };
      }
      return { ...replacement, recovery: 'full_text' as const };
    });
  }
}
