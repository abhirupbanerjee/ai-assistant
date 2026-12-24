import { openPackage } from './office';
import { hash } from '../artifact-preview/policy';
import { sql } from 'kysely';
import type { Store } from './context';

export type FileResult = {
  name: string;
  status: 'passed' | 'failed' | 'not run' | 'blocked';
  detail: string;
};
export type FileReview = {
  digest: string;
  policy: number;
  results: FileResult[];
  source?: string;
  head?: string;
  verified?: boolean;
};
export function reviewFile(
  name: string,
  data: Buffer,
  pages: { text: string; pageNumber: number; blank?: boolean }[],
): FileReview {
  const results: FileResult[] = [];
  const check = (name: string, failures: string[], ok: string) =>
    results.push({
      name,
      status: failures.length ? 'failed' : 'passed',
      detail: failures.slice(0, 10).join(' · ') || ok,
    });
  const type = name.split('.').pop()?.toLowerCase();
  const empty = pages
    .filter((p) => !p.text.trim() && !p.blank)
    .map((p) => 'Page or sheet ' + p.pageNumber + ' requires manual verification or OCR');
  check(
    'Extracted content',
    pages.length ? empty : ['No readable pages'],
    pages.length + ' readable sections',
  );
  if (type === 'xlsx') {
    const errors = pages
      .filter((p) => /\[uncalculated\]|#(?:REF!|DIV\/0!|VALUE!|N\/A|NAME\?|NUM!)/.test(p.text))
      .map((p) => p.text.split('\n')[0].slice(0, 100) + ' · Missing cached value or cell error');
    check('Formula caches', errors, 'No missing formula results or cell errors detected');
  }
  if (type === 'docx') {
    const xml = openPackage(data).readAsText('word/document.xml');
    const missing = Array.from(xml.matchAll(/<w:tbl[ >][\s\S]*?<\/w:tbl>/g)).flatMap(([t], i) =>
      ((t.match(/<w:tr[ >]/g)?.length??0)<2 || /<w:tblHeader\b/.test(t)) ? [] : ['Table ' + (i + 1) + ' · Enable repeating header'],
    );
    check('Table headers', missing, 'No missing header flags detected');
  }
  if (type === 'pptx') {
    const zip = openPackage(data);
    const failures: string[] = [];
    const matches = pages.filter((p) =>
      /architecture|performance map|kpi tree/i.test(p.text.split('\nNotes\n')[0].slice(0, 170)),
    );
    if (/architecture|solution design/i.test(name) && !matches.length)
      failures.push('Dedicated architecture slide missing');
    for (const p of matches) {
      const xml = zip.readAsText('ppt/slides/slide' + p.pageNumber + '.xml');
      const ids = new Set(Array.from(xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g), (m) => m[1]));
      const wires = Array.from(xml.matchAll(/<p:cxnSp\b[\s\S]*?<\/p:cxnSp>/g), (m) => m[0]);
      if (
        !wires.length ||
        wires.some((w) =>
          ['stCxn', 'endCxn'].some(
            (tag) => !ids.has(w.match(new RegExp('<a:' + tag + '\\b[^>]*\\bid="(\\d+)"'))?.[1] || ''),
          ),
        )
      )
        failures.push('Slide ' + p.pageNumber + ' · Use native shapes and attach both connector ends');
    }
    if (matches.length || failures.length)
      check('Architecture objects', failures, 'Attached connector endpoints found');
  }
  if (type === 'md') {
    const md = data.toString();
    check(
      'Markdown structure',
      [
        ...(!/^# .+/m.test(md) ? ['Missing title'] : []),
        ...(/\]\(\s*\)/.test(md) ? ['Missing link target'] : []),
      ],
      'Title and link targets present',
    );
  }
  if (['docx', 'xlsx', 'pptx'].includes(type || ''))
    results.push({
      name: 'Rendered layout',
      status: 'not run',
      detail: 'Check the rendered pages separately.',
    });
  return { digest: hash(data), policy: 1, results };
}

export async function saveReview(db: Store, file: string, review: FileReview) {
  await sql`INSERT INTO project_file_reviews(file,digest,report)
 SELECT id,digest,${JSON.stringify(review)}::jsonb FROM project_files WHERE id=${file} AND digest=${review.digest}`.execute(
    db,
  );
}

export async function reviewCandidate(
  file: { name: string; data: Buffer },
  signal: AbortSignal,
  generated = false,
) {
  const { extractLocal } = await import('./context');
  const pages = await extractLocal(file.data, file.name);
  const review = reviewFile(file.name, file.data, pages);
  const layout = review.results.find((r) => r.name === 'Rendered layout');
  const format = file.name.split('.').pop()?.toLowerCase();
  if (layout && (format === 'pptx' || format === 'xlsx' || (generated && format === 'docx'))) {
    try {
      const { inspect, extractPdfPages } = await import('../artifact-preview/validation');
      if (format !== 'docx') await inspect(file.data, format, signal);
      const pdf = await (await import('../artifact-preview/provider')).convertForReview(file.data, format, signal);
      const rendered = await extractPdfPages(pdf, true);
      const missing = rendered.filter((p) => !p.text.trim()).map((p) => p.pageNumber);
      const failed =
        !rendered.length || missing.length > 0 || (format === 'pptx' && rendered.length !== pages.length);
      layout.name = 'Rendered page coverage';
      layout.status = failed ? 'failed' : 'passed';
      layout.detail =
        rendered.length +
        ' rendered pages. ' +
        (missing.length ? 'Inspect pages ' + missing.join(', ') : 'Check visual alignment separately.');
    } catch {
      layout.status = 'blocked';
      layout.detail = 'Could not validate or render this revision.';
    }
  }
  return review;
}
export async function generatedReview(name: string, data: Buffer) {
  try {
    const review = await reviewCandidate({ name, data }, AbortSignal.timeout(60000), true);
    const issues = review.results.filter((r) => r.status !== 'passed').map((r) => r.name + ' · ' + r.detail);
    const rendered = review.results.some((r) => r.name === 'Rendered page coverage' && r.status === 'passed');
    return {
      ...review,
      issues,
      passed: !issues.length,
      verified: issues.length ? 'draft' : rendered ? 'render' : 'structure',
    };
  } catch {
    return { digest: hash(data), passed: false, verified: 'draft', issues: ['Could not inspect this file.'] };
  }
}
export async function runReview(
  db: Store,
  file: { id: string; name: string; data: Buffer },
  signal: AbortSignal,
) {
  const review = await reviewCandidate(file, signal);
  await saveReview(db, file.id, review);
  return review;
}
