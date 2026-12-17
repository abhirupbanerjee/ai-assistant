// Always available, including offline. Expand concepts for recall and retain
// exact terms for ranking. Never send private passages to a remote fallback.
const concepts = [
  [
    'npl',
    'nonperforming',
    'non-performing loans',
    'bad loans',
    'impaired loans',
    'delinquency',
    'credit quality',
  ],
  ['capital adequacy', 'solvency', 'car', 'capital ratio', 'rwa'],
  ['roa', 'return on assets', 'earnings', 'profitability'],
  ['liquidity', 'liquid assets', 'cash buffer'],
  ['aml', 'anti money laundering', 'money laundering'],
  ['overdue', 'delayed', 'past due', 'late', 'backlog'],
  ['filings', 'submissions', 'reporting', 'returns'],
  ['decision', 'approved', 'agreed', 'accepted', 'agreement', 'confirmed', 'selected'],
  ['limit', 'minimum', 'target', 'threshold', 'floor'],
  ['revenue', 'turnover', 'sales'],
  ['cost', 'expense', 'spending', 'budget'],
  ['customer', 'client', 'buyer'],
  ['shipment', 'delivery', 'dispatch', 'deliveries'],
  ['presentation', 'briefing', 'slides', 'pptx', 'deck'],
  ['workbook', 'excel', 'xlsx', 'spreadsheet'],
  ['remediation', 'action', 'resolution', 'corrective', 'mitigation'],
];
const stop = new Set(
  'the and for what from this that with can our file use how are was you please previous latest about show have which should were did does when where who next tell them here there they had has earlier'.split(
    ' ',
  ),
);
export function termsFor(query: string) {
  const text = query.toLowerCase();
  const exact = [...new Set(text.match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .filter((w) => !stop.has(w))
    .slice(0, 18)
    .map((w) => w.slice(0, 64));
  const terms = new Set(exact);
  for (const group of concepts) {
    if (!group.some((x) => (x.includes(' ') ? text.includes(x) : exact.includes(x)))) continue;
    for (const concept of group)
      for (const token of concept.match(/[a-z]{3,}/g) ?? []) if (!stop.has(token)) terms.add(token);
  }
  return { exact, terms: [...terms].slice(0, 48) };
}
export type Embedder = { model: string; encode: (texts: string[]) => Promise<number[][]> };
export function localEncoder(): Embedder | undefined {
  const model = process.env.PROJECT_LOCAL_EMBEDDINGS;
  if (model !== 'mxbai-embed-large' && model !== 'bge-m3') return;
  return {
    model,
    async encode(texts) {
      const { createLocalEmbeddings } = await import('../local-embeddings');
      return createLocalEmbeddings(texts, model);
    },
  };
}
export function similarity(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let aa = 0,
    bb = 0,
    ab = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  return ab / Math.sqrt(aa * bb) || 0;
}
export function searchQuery(terms: string[]) {
  // All tokens come from the letters-and-digits allowlist in termsFor.
  return terms.join(' | ');
}
