import { textIssues } from '../agent-registry/requirements';
import { normalizeMarkdown } from '../docgen/md-builder';
import { getRequestContext } from '../request-context';
import { facts, type Peer } from './turn';
import type { DocumentFormat } from '../docgen/document-generator';
import { reviewFile } from '../projects/file-review';
import { review, type Edit, type Candidate } from './agent';
import { browserView, pages } from './render';

function oneTypo(a: string, b: string) {
  if (a === b) return true;
  if (a.length > b.length) return oneTypo(b, a);
  if (b.length - a.length > 1 || a.length < 4) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.length === b.length
    ? a.slice(i + 1) === b.slice(i + 1) ||
        (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    : a.slice(i) === b.slice(i + 1);
}

// A model may select a metric. Only an independently calculated numeric
// result from a verified workbook in this request may supply the new value.
export function syncMetric(text: string, label: string, related: Peer[], brief: string) {
  const key = label.toLowerCase().trim();
  const rows = related
    .filter((f) => f.format === 'xlsx')
    .flatMap((f) => f.calculated ?? [])
    .filter((f) => f.label === key);
  if (rows.length !== 1 || !/^-?\d+(?:\.\d+)?%?$/.test(rows[0].value)) throw Error();
  const expected = rows[0].value;
  if (related.flatMap((f) => f.facts).some((f) => f.label === key && f.value !== expected)) throw Error();
  const lines = text.split('\n');
  const matches = lines
    .map((s, i) => ({ i, value: facts(s).find((f) => f.label === key)?.value }))
    .filter((f) => f.value !== undefined);
  if (matches.length !== 1) throw Error();
  const { i, value } = matches[0];
  if (
    !value ||
    value === expected ||
    !/^-?\d+(?:\.\d+)?%?$/.test(value) ||
    expected.endsWith('%') !== value.endsWith('%') ||
    (/\d/.test(brief) && brief.includes(value)) ||
    brief.toLowerCase().includes(key) ||
    /[|<>]|\x60/.test(lines[i]) ||
    (lines
      .slice(0, i)
      .join('\n')
      .match(/\x60{3}/g)?.length ?? 0) % 2
  )
    throw Error();
  const source = lines[i];
  lines[i] = source.replace(/-?[\d,]+(?:\.\d+)?%?(?=\s*\.?\s*$)/, expected);
  if (facts(lines[i])[0]?.value !== expected) throw Error();
  return lines.join('\n');
}

export function editDocument(text: string, edits: Edit[], related: Peer[] = []) {
  for (const e of edits)
    if (e.op === 'sync') text = syncMetric(text, e.label, related, getRequestContext().userMessage ?? '');
  edits = edits.filter((e) => e.op !== 'sync');
  const patches = edits
    .map((e) => {
      if (e.op !== 'replace') throw Error();
      const { before, after } = e;
      const offset = text.indexOf(before);
      if (offset < 0 || offset !== text.lastIndexOf(before) || before === after) throw Error();
      const line = text.slice(
        text.lastIndexOf('\n', offset - 1) + 1,
        text.indexOf('\n', offset) === -1 ? undefined : text.indexOf('\n', offset),
      );
      if (
        /[<>[\]{}\\/:@=~]|https?|\x60/i.test(line) ||
        /[^\p{L} #*.,'’\-]/u.test(before + after) ||
        (text.slice(0, offset).match(/\x60{3}/g)?.length ?? 0) % 2
      )
        throw Error();
      if (
        [before, after].some((s) =>
          /\b(?:no|not|never|true|false|yes|must|may|can|cannot|shall|without|except|and|or|none|million|billion)\b/i.test(
            s,
          ),
        )
      )
        throw Error();
      const clean = (s: string) =>
        s
          .replace(/^#{1,6} +/, '')
          .trim()
          .replace(/ +/g, ' ')
          .toLowerCase();
      if (
        !oneTypo(clean(before), clean(after)) ||
        !clean(after) ||
        (before.includes('#') && offset > 0 && text[offset - 1] !== '\n')
      )
        throw Error();
      return { offset, before, after };
    })
    .sort((a, b) => b.offset - a.offset);
  let limit = text.length;
  for (const { offset, before, after } of patches) {
    if (offset + before.length > limit) throw Error();
    text = text.slice(0, offset) + after + text.slice(offset + before.length);
    limit = offset;
  }
  return text;
}

export async function reviewDocument<T extends Candidate>(
  format: DocumentFormat,
  title: string,
  content: string,
  build: (source: string) => Promise<T>,
) {
  const create = async (source: string) => ({ ...(await build(source)), source });
  // Review patches must address the exact normalized Markdown we emit.
  const original = await create(format === 'md' ? normalizeMarkdown(title, content) : content);
  return review({
    format,
    title,
    original,
    inspect: async ({ buffer, source }, signal) => {
      const {teamDelivery,artifactBatch}=getRequestContext();
      // When a deck accompanies a document, verify its diagrams in the deck.
      const checks=(visible:string) => teamDelivery ?
        textIssues(artifactBatch?.includes('pptx') ? [] : teamDelivery.requirements(),visible) : [];
      if (format === 'md') {
        const text = buffer.toString();
        const issues = reviewFile('output.md', buffer, [{ text, pageNumber: 1 }])
          .results.filter((r) => r.status === 'failed')
          .map((r) => r.detail);
        if ((text.match(/^\s*\x60{3}/gm)?.length ?? 0) % 2) issues.push('Unclosed code fence.');
        return { text, source, images: [], issues: [...issues,...checks(text)] };
      }
      const result =
        format === 'html' ? await browserView(buffer, false, signal) : await pages(buffer, format, signal);
      return { ...result, issues:[...result.issues,...checks(result.text)], source, text: source + '\n' + result.text };
    },
    repair: ({ source }, edits, _, related) => create(editDocument(source, edits, related)),
  });
}
