import type { SlideDefinition } from '@/types/pptx-gen';

function links(value = '') {
  const urls = new Set<string>();
  for (const [raw] of value.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    try {
      const url = new URL(raw.replace(/[.,;:)\]]+$/, ''));
      if (!url.hostname.includes('.') || url.username || url.password) continue;
      url.hash = '';
      urls.add(url.href);
    } catch {
      /* Malformed text is not a citation. */
    }
  }
  return urls;
}

export function reference(value?: string) {
  const v = value?.trim();
  if (!v || /^(?:tbd|n\/a|none|unknown|missing|pending|unverified|not available)\.?$/i.test(v)) return '';
  if (/^https?:/i.test(v) && !links(v).size) return '';
  return v;
}

// These are the same fields that composition.ts emits to the notes.
// Presence is a provenance check. Numerical validation remains independent.
export function slideSource(s: SlideDefinition) {
  const notes = s.speakerNotes ?? '';
  return (
    reference(s.evidence) ||
    [...links(notes)].join(' ') ||
    reference(notes.match(/^\s*(?:sources?|references?)\s*:\s*(.+)$/im)?.[1])
  );
}

export function hasSources(s: SlideDefinition) {
  if (slideSource(s)) return true;
  const facts = s.claims?.filter((c) => c.status === 'observed' || c.status === 'calculated');
  return !!facts?.length && facts.every((c) => reference(c.source));
}

const months = 'January February March April May June July August September October November December'.split(
  ' ',
);
const monthPattern = new RegExp('\\b(' + months.join('|') + ')\\b', 'gi');

export function missingReleases(request: string, pages: SlideDefinition[]) {
  if (!/\bmonthly (?:news )?releases?\b/i.test(request) || !/\b(?:links?|urls?)\b/i.test(request)) return [];
  const period = request.match(/[^.!?\n]*\bmonthly (?:news )?releases?\b[^.!?\n]*/i)?.[0] ?? '';
  const requested = new Set(period.match(monthPattern)?.map((m) => m.toLowerCase()));
  if (!requested.size) return [];
  const notes = pages
    .flatMap((s) => [s.speakerNotes, s.evidence, ...(s.claims ?? []).map((c) => c.source)])
    .join('\n');
  const urls = links(notes);
  const missing = months.filter(
    (m) =>
      requested.has(m.toLowerCase()) &&
      new RegExp(
        '\\b' + m + '\\b[^.\\n]{0,60}\\b(?:not (?:retrieved|found|verified)|missing|unavailable)\\b',
        'i',
      ).test(notes),
  );
  if (missing.length)
    return ['Missing requested monthly release link in notes for ' + missing.join(', ') + '.'];
  const labeled = new Set<string>();
  for (const line of notes.split('\n')) {
    if (!links(line).size) continue;
    const labels = line.match(monthPattern);
    if (labels?.length === 1) labeled.add(labels[0].toLowerCase());
  }
  // Do not require a particular note format. When the author labels the
  // releases individually, identify gaps instead of counting unrelated URLs.
  if (labeled.size >= 2 && [...requested].some((m) => labeled.has(m))) {
    const absent = months.filter((m) => requested.has(m.toLowerCase()) && !labeled.has(m.toLowerCase()));
    if (absent.length) return ['Check monthly release links for ' + absent.join(', ') + ' in notes.'];
  }
  if (urls.size < requested.size)
    return [
      'Check requested monthly releases in notes. Found ' +
        urls.size +
        ' distinct links for ' +
        requested.size +
        ' months.',
    ];
  return [];
}
