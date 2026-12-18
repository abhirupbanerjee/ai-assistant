import { createHash } from 'node:crypto';

// Bound script-generated output separately from the existing HTML download cap.
// Never turn an oversized page into a successful comparison of a prefix.
export const maxVisibleText = 4_000_000;
const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();

export function compareText(raw: string, title: string, phrase: string, reader: 'static' | 'rendered') {
  if (raw.length > maxVisibleText || title.length > maxVisibleText) return;
  // Keep innerText line boundaries for filtering. One space per break lets a
  // literal phrase span lines while preserving offsets into the original lines.
  const lines = raw
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\n ]*/g, '\n')
    .trim();
  const text = lines.replace(/\n/g, ' ');
  if (!text) return;
  const term = normalize(phrase);
  const hash = createHash('sha256');
  let first = 0;
  let matches: number | null = null;
  if (!term) {
    hash.update(JSON.stringify([normalize(title), text]));
  } else {
    first = -1;
    matches = 0;
    const literal = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    let end = -1;
    for (let hit = literal.exec(text); hit; hit = literal.exec(text)) {
      if (first < 0) first = hit.index;
      matches++;
      // Include each matching line exactly once, even on long lines with many hits.
      if (literal.lastIndex <= end) continue;
      const start = Math.max(end + 1, lines.lastIndexOf('\n', hit.index) + 1);
      const next = lines.indexOf('\n', literal.lastIndex);
      end = next < 0 ? lines.length : next;
      hash.update(lines.slice(start, end)).update('\n');
    }
  }
  const start = Math.max(0, first - 90);
  return {
    excerpt: first < 0 ? '' : text.slice(start, start + 400),
    textComparison: { version: 1, reader, characters: text.length, matches, digest: hash.digest('hex') },
  } as const;
}
