import type { Format } from './settings';
import { reviewNotices } from './notices';
import { conflicts, type Peer } from './turn';

type Call = { function: { name: string; arguments: string } };
const formats = new Map<string, Format>([
  ['xlsx_gen', 'xlsx'],
  ['pptx_gen', 'pptx'],
  ['html_gen', 'html'],
  ['file_to_html', 'html'],
  ['image_gen', 'image'],
  ['chart_gen', 'chart'],
  ['diagram_gen', 'diagram'],
]);
export function artifactFormat(name: string, raw: string): Format | undefined {
  if (name !== 'doc_gen') return formats.get(name);
  try {
    const { format } = JSON.parse(raw);
    if (['docx', 'md', 'html', 'pdf'].includes(format)) return format;
  } catch {
    /* normal tool validation handles bad arguments */
  }
}

// Only infer a list for explicit multi-file exports. Avoid treating source
// files, alternatives or negative instructions as requests to generate more.
export function requestedFiles(message: string): Format[] {
  if (
    !/\b(create|make|produce|generate|export|deliver|prepare|build)\b/i.test(message) ||
    !/\b(?:files|outputs|deliverables|downloads|documents)\b/i.test(message) ||
    /\b(?:from|based on|using|read|review|summarize|analyse|analyze|import)\s+(?:the |my |these |a |an )?(?:source |input )?(?:excel|word|pdf|xlsx|docx|workbook|markdown|pptx|html)\b/i.test(
      message,
    ) ||
    /\b(?:instead|either|or|except|without|exclude|skip|attached|upload(?:ed)?|convert|existing|don't|do not|only one|not (?:a |an )?(?:word|excel|pdf|docx|xlsx|markdown|pptx|html))\b/i.test(
      message,
    )
  )
    return [];
  const result: Format[] = [];
  for (const [format, pattern] of [
    ['xlsx', /\b(?:excel|xlsx|xlsx_gen|workbook)\b/i],
    ['docx', /(?<![\w-])(?:word|docx)\b/i],
    ['pdf', /\bpdf\b/i],
    ['md', /\b(?:markdown|md)\b/i],
    ['pptx', /\b(?:powerpoint|pptx)\b/i],
    ['html', /\bhtml\b/i],
  ] as const)
    if (pattern.test(message)) result.push(format);
  const count = message
    .match(
      /\b(two|three|four|five|six|\d+)\s+(?:(?:independent|separate|downloadable)\s+)*(?:files|outputs|deliverables|downloads|documents)\b/i,
    )?.[1]
    ?.toLowerCase();
  const written = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
  if (count && result.length !== (Number(count) || written.indexOf(count))) return [];
  if (!count && !/\b(?:and|plus|both)\b/i.test(message)) return [];
  return result.length >= 2 ? result : [];
}

export function planArtifacts<T extends Call>(calls: T[], requested: Format[]) {
  const kind = (c: T) => artifactFormat(c.function.name, c.function.arguments);
  const planned = calls.map(kind).filter((f): f is Format => !!f);
  const manifest = [...planned, ...requested.filter((f) => !planned.includes(f))];
  // Never move calls across tools with unrelated side effects. Preserve
  // provider replay order separately. A workbook must finish registration
  // before dependent prose can consume a verified calculation.
  const ordered =
    planned.length === calls.length && planned.includes('xlsx')
      ? [...calls].sort((a, b) => Number(kind(b) === 'xlsx') - Number(kind(a) === 'xlsx'))
      : calls;
  return { manifest, ordered };
}

// Reconcile the final receipts with exactly the peers registered by this
// request. A draft, skipped check or repeated digest cannot stand in for a
// second verified file. Never send the source material back to a provider.
export function checkDeliveredSet(outputs: Record<string, unknown>[], files: Peer[] = []): string {
  const documents = outputs.filter((r) => r.document);
  if (documents.length < 2) return '';
  const remaining = files.slice();
  const checked: Peer[] = [];
  const issues: string[] = [];
  let incomplete = false;
  for (const result of documents) {
    const doc = result.document as { digest?: string; fileType?: string };
    const review = result.review as { passed?: boolean; digest?: string } | undefined;
    const i = remaining.findIndex((f) => f.digest === doc.digest && f.format === doc.fileType);
    if (i < 0 || !review?.passed || !doc.digest || doc.digest !== review.digest) {
      incomplete = true;
      continue;
    }
    const [file] = remaining.splice(i, 1);
    issues.push(...conflicts(file.facts, checked).map((problem) => file.format + ' · ' + problem));
    checked.push(file);
  }
  return [
    incomplete ? 'Cross-file consistency could not be verified for every file.' : '',
    issues.length
      ? 'Conflicting figures across files require review.\n' + reviewNotices(false, issues, [], [])
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
