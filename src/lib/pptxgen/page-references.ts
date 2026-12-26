import type { Frame } from './storyboard';

// The writer numbers source slides. Only rewrite explicit slide references,
// never page numbers in citations, source URLs, keys, chart values or IDs.
export function slideReferences(starts: number[], count: number, issues: string[]) {
  return (text: string) =>
    text.replace(
      /https?:\/\/[^\s]+|\b(slides?\s+#?)(\d{1,3}(?:\s*(?:to\b|through\b|[-–—]|,?\s+and\b|,|&)\s*#?\d{1,3})*)\b/gi,
      (match, word?: string, refs?: string) => {
        if (!word || !refs) return match;
        // A comma following a singular reference can introduce data.
        const split = /^slide\s/i.test(word) ? refs.search(/,|&|\band\b/i) : -1;
        const suffix = split < 0 ? '' : refs.slice(split);
        if (split >= 0) refs = refs.slice(0, split);
        let invalid = false;
        const mapped = refs.replace(/\d+/g, (value, offset) => {
          const n = Number(value);
          if (!starts[n - 1]) {
            invalid = true;
            return value;
          }
          const end = /(?:to|through|[-–—])\s*#?$/i.test(refs.slice(0, offset));
          return String(end ? (starts[n] ?? count + 1) - 1 : starts[n - 1]);
        });
        if (invalid) issues.push('Invalid slide reference · ' + match);
        return invalid ? match : word + mapped + suffix;
      },
    );
}

export function resolveVisible(frame: Frame, resolve: (s: string) => string) {
  if (frame.revisionGuide) return;
  for (const key of ['title', 'description', 'takeaway', 'content', 'leftContent', 'rightContent'] as const) {
    const value = frame[key];
    if (value) frame[key] = resolve(value);
  }
  const rows = (r: string[][]) => r.map((row) => row.map((v) => (typeof v === 'string' ? resolve(v) : v)));
  if (frame.tableData) frame.tableData = { ...frame.tableData, rows: rows(frame.tableData.rows) };
  if (frame.iconGridData)
    frame.iconGridData = {
      ...frame.iconGridData,
      items: frame.iconGridData.items.map((i) => ({ ...i, title: resolve(i.title), desc: resolve(i.desc) })),
    };
  if (!frame.exhibit) return;
  // Pagination can reuse blocks. Do not remap the source or a sibling twice.
  const e = (frame.exhibit = structuredClone(frame.exhibit));
  if (e.callout) e.callout = resolve(e.callout);
  if (e.required) e.required = e.required.map(resolve);
  for (const b of e.blocks) {
    if (b.title) b.title = resolve(b.title);
    if (b.kind === 'table') b.rows = rows(b.rows);
    if (b.kind === 'statement') {
      b.text = resolve(b.text);
      if (b.detail) b.detail = resolve(b.detail);
    }
    if ('items' in b)
      for (const item of b.items) {
        item.label = resolve(item.label);
        if (item.detail) item.detail = resolve(item.detail);
      }
  }
}
