// Stable promotion within already authorized provider results. Do not fetch
// arbitrary links from summaries or infer official status from a title alone.
const primarySources: [RegExp, string][] = [
  [/\b(?:wcag|w3c|web content accessibility guidelines)\b/i, 'w3.org'],
  [/\b(?:WHO|[Ww]orld [Hh]ealth [Oo]rganization)\b/, 'who.int'],
  [/\b(?:ietf|rfc\s*\d+)\b/i, 'rfc-editor.org'],
  [/\b(?:openai|chatgpt)\b/i, 'openai.com'],
  [/\b(?:azure|microsoft)\b/i, 'microsoft.com'],
  [/\b(?:mozilla|mdn)\b/i, 'mozilla.org'],
];

export function preferredHosts(query: string) {
  const hosts = new Set<string>();
  for (const match of query.matchAll(/(?:site:|https?:\/\/)([a-z0-9.-]+\.[a-z]{2,})\b/gi)) {
    hosts.add(match[1].toLowerCase().replace(/^www\./,''));
  }
  if (/\b(?:official|primary source|original source|specification|standard|documentation)\b/i.test(query)) {
    for (const [pattern,host] of primarySources) if (pattern.test(query)) hosts.add(host);
  }
  return [...hosts].sort();
}

export function rankSearchResults<T>(results: T[], hosts: string[]): T[] {
  if (!hosts.length) return results;
  const primary: T[] = [], others: T[] = [];
  for (const item of results) {
    let matches = false;
    try {
      const url = new URL(String((item as {url?:unknown}).url));
      matches = url.protocol === 'https:' && hosts.some(h => url.hostname === h || url.hostname.endsWith('.' + h));
    } catch { /* keep unknown records in their original group */ }
    (matches ? primary : others).push(item);
  }
  return [...primary, ...others];
}

// Parallel tool calls are merged before display. Keep the provider scores
// intact and promote requested hosts before the panel truncates its list.
export function displaySources<T extends { score: number; url?: string }>(sources: readonly T[], query = '') {
  return rankSearchResults([...sources].sort((a, b) => b.score - a.score), preferredHosts(query));
}
