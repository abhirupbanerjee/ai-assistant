import { getRequestContext, runWithContextAsync } from '../request-context';
import type { Format } from './settings';

export type Fact = { label: string; value: string };
export type Peer = { format: Format; digest: string; facts: Fact[]; excerpt: string; calculated?: Fact[] };
export type Turn = { files: Peer[]; queue: Promise<void> };

// Serialize generation through persistence, including tools dispatched with Promise.all.
// A failed registration must never seed another file's comparison.
export async function inReviewTurn(work: () => Promise<string>) {
  const scope = getRequestContext();
  const turn = (scope.artifactTurn ??= { files: [], queue: Promise.resolve() });
  const previous = turn.queue;
  let release!: () => void;
  turn.queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  const pending: { file?: Peer } = {};
  try {
    const response = await runWithContextAsync({ artifactPending: pending }, work);
    if (pending.file) {
      const result = JSON.parse(response);
      if (
        result.success &&
        result.review?.passed &&
        result.review.digest === pending.file.digest &&
        turn.files.length < 21
      )
        turn.files.push(pending.file);
    }
    return response;
  } finally {
    release();
  }
}

export function peers(enabled: boolean) {
  if (!enabled) return [];
  const files = getRequestContext().artifactTurn?.files ?? [];
  if (files.length > 20) throw Error('Review capacity');
  return files.slice();
}
export function remember(file: Peer) {
  const pending = getRequestContext().artifactPending;
  if (pending) pending.file = file;
}

export function facts(text: string, issues?: string[]): Fact[] {
  // Only isolated labelled scalars and two-column rows are comparable without interpretation.
  // Preserve period, entity and scenario in the label. Repeated labels are ambiguous.
  // Distinct table rows can belong to different sheets or scenarios.
  // Compare direct "label: value" statements separately from table cells.
  const statements = new Map<string, string>();
  const found = new Map<string, string | null>();
  for (const line of text.split(/\r?\n/)) {
    const s = line.replace(/^\s*[-#•]+\s+|^\s*\||\|\s*$|\*\*/g, '').trim();
    const m =
      /^([\p{L}][\p{L}\p{N} ()/_.-]{1,78}?)\s*(?:[:=|\t]|\bis\b)\s*([$£€]?)\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|USD|EUR|GBP)?\.?$/iu.exec(
        s,
      );
    if (!m) continue;
    const label = m[1].trim().toLowerCase().replace(/\s+/g, ' ');
    if (/^(total|sum|count|value|amount|price|date|year|page|example|average|rate|subtotal)$/.test(label))
      continue;
    const n = Number(m[3].replaceAll(',', ''));
    if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) continue;
    const value = m[2] + n + (m[4]?.toUpperCase() ?? '');
    if (issues && /[:=]/.test(s)) {
      const prior = statements.get(label);
      if (prior && prior !== value)
        issues.push(
          'Conflicting values for ' +
            label +
            ' (' +
            prior +
            ' vs ' +
            value +
            '). Check the period, scenario and source.',
        );
      statements.set(label, value);
    }
    found.set(label, found.has(label) && found.get(label) !== value ? null : value);
  }
  return [...found].flatMap(([label, value]) => (value === null ? [] : [{ label, value }]));
}
export function conflicts(current: Fact[], others: Peer[]) {
  const problems = new Set<string>();
  for (const { format, facts } of others) {
    const lookup = new Map(facts.map((f) => [f.label, f.value]));
    for (const { label, value } of current) {
      const other = lookup.get(label);
      if (other !== undefined && other !== value)
        problems.add(
          'Check ' + label + ' against the ' + format + ' output (' + other + ' vs ' + value + ').',
        );
    }
  }
  return [...problems];
}
export function peer(
  format: Format,
  digest: string,
  text: string,
  visible: Fact[] = [],
  issues?: string[],
): Peer {
  return { format, digest, facts: [...facts(text, issues), ...visible], excerpt: text.slice(0, 2400) };
}
