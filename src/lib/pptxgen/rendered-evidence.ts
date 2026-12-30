import { extractPdfPages } from '../artifact-preview/validation';
import { fingerprint } from './disposition';
import type { PresentationReview } from '@/types/pptx-gen';

// Never serialize extracted page text with review metadata. Each entry belongs
// to one PPTX and one preview, and expires with the in-memory export.
const cache = new WeakMap<Buffer, { digest: string; pdf: string; pages: string[] }>();

export function captureRender(buffer: Buffer, pdf: Buffer, rows: {pageNumber: number; text: string}[]) {
  if (rows.length && rows.every((r, i) => r.pageNumber === i + 1))
    cache.set(buffer, { digest: fingerprint(buffer), pdf: fingerprint(pdf), pages: rows.map(r => r.text) });
}

export function verifiedRender(buffer: Buffer, review: PresentationReview): readonly string[] {
  const item = cache.get(buffer);
  if (!item || item.pages.length !== review.pages || item.digest !== review.digest ||
      item.pdf !== review.production?.pdfDigest || item.digest !== fingerprint(buffer)) return [];
  return item.pages;
}

// Ordinary exports reuse the critic's page extraction. A saved draft can be
// restored in another process, so recover its pages only from matching bytes.
export async function restoreRender(buffer: Buffer, pdf: Buffer | undefined, review: PresentationReview) {
  if (!pdf || verifiedRender(buffer, review).length || review.digest !== fingerprint(buffer) ||
      review.production?.pdfDigest !== fingerprint(pdf)) return;
  const pages = await extractPdfPages(pdf).catch(() => []);
  captureRender(buffer, pdf, pages);
}

const normal = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export function hasLabel(text: string, value: string) {
  const page = normal(text);
  const label = normal(value);
  if (!label) return false;
  // Do not credit 29 for 129, 29.5 or a negative value.
  for (let i = page.indexOf(label); i >= 0; i = page.indexOf(label, i + 1)) {
    const left = page.slice(0, i), right = page.slice(i + label.length);
    if (/^\d/.test(label) && /(?:[\d−-]|\d[.,])$/.test(left)) continue;
    if (/\d$/.test(label) && /^(?:\d|[.,]\d)/.test(right)) continue;
    return true;
  }
  return false;
}

type Finding = { page?: number; issue: string };
const source = /\b(?:citations?|cites?|cited|citing|sources?|references?|attribution|footnotes?)\b/i;
const location = /\b(?:on[- ](?:the )?(?:slide|page)|visible|displayed|printed|footer|source (?:label|field|line)|slide['’]s source)\b/i;

function needsCitationCheck(finding: Finding, proof: string) {
  return (source.test(finding.issue) && location.test(finding.issue)) ||
    (source.test(proof) && location.test(proof)) ||
    (source.test(finding.issue) && /\b(?:added|printed|displayed|visible|on[- ]slide)\b/i.test(proof));
}

// Resolution evidence is model output, not proof by itself. Bind a claimed
// printed citation to a specific page and verbatim source text from its PDF.
export function citationVerified(finding: Finding, proof: string, batch: number[], pages: readonly string[]) {
  if (!needsCitationCheck(finding, proof)) return true;
  const page = finding.page ?? Number(/\b(?:page|slide) (\d+)\b/i.exec(finding.issue)?.[1]);
  if (!page || !batch.includes(page) || !pages[page - 1]) return false;
  const quote = /\bvisible citation\s*:\s*["“]([^"”]{4,220})["”]/i.exec(proof)?.[1];
  if (!quote || /^(?:illustrative(?: example)?|source|citation|illustration)$/i.test(quote.trim())) return false;
  return hasLabel(pages[page - 1], quote);
}
