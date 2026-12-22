import type { Frame } from './storyboard';

// Guard older, unbound decks even when both model reviewers return no findings.
// These checks raise issues only. Never infer the destination of missing units
// or silently change a supplied historical amount.
export function balanceIssues(pages: Frame[], copy: string[]) {
  const issues = new Set<string>();
  const prices = new Map<string, Set<number>>();
  function price(symbol: string, amount: number) {
    if (!prices.has(symbol)) prices.set(symbol, new Set());
    prices.get(symbol)!.add(Math.round(amount * 100));
  }
  const clean = copy.map((s) => s.replace(/(?<=\d),(?=\d{3}\b)/g, '').replace(/\s+/g, ' '));
  for (const text of clean) {
    for (const m of text.matchAll(
      /\bfixed(?:\s+(?:price|rate|at|of)){0,3}\s*:?\s*(\d+(?:\.\d+)?)%\s+of\s+([$£€])(\d+(?:\.\d+)?)/gi,
    ))
      price(m[2], (Number(m[3]) * Number(m[1])) / 100);
    for (const m of text.matchAll(
      /(?:\b(?:fixed|flat|unit|resale)\s+price(?:\s+(?:of|at))?\s*:?\s*|(?:e\.g\.\s*)?)([$£€])(\d+(?:\.\d+)?)\s+(?:per (?:seat|ticket|unit)|on a [$£€]\d+(?:\.\d+)? seat)\b/gi,
    ))
      price(m[1], Number(m[2]));
  }
  const sales = new Set(
    clean.flatMap((text) =>
      Array.from(
        text.matchAll(/\b(\d+)\s+(?:(?:seats?|units?|tickets?)\s+(?:sold|resold)|resales?)\b/gi),
        (m) => Number(m[1]),
      ),
    ),
  );
  for (const [i, p] of pages.entries()) {
    const at = 'Authored slide ' + (i + 1) + ' · ';
    const blocks = p.exhibit?.blocks ?? [];
    const charts = [...(p.chartData ? [p.chartData] : []), ...blocks.filter((b) => b.kind === 'chart')];
    for (const c of charts) {
      if (c.series.length !== 2) continue;
      const [before, after] = c.series;
      const categories = c.categories.join(' ');
      const inventory =
        /\b(returned|returns|available|unsold|empty|unfilled)\b/i.test(categories) &&
        /\b(filled|allocated|resold|sold|booked|claimed)\b/i.test(categories);
      const pair =
        /\b(before|baseline|typical|without)\b/i.test(before.name) &&
        /\b(after|with|proposed)\b/i.test(after.name);
      if (
        !inventory ||
        !pair ||
        !c.series.every((s) => s.values.every((v) => Number.isSafeInteger(v) && v >= 0))
      )
        continue;
      const totals = c.series.map((s) => s.values.reduce((n, v) => n + v, 0));
      if (totals[0] !== totals[1])
        issues.add(
          at +
            'Reconcile the before and after inventory. Totals differ by ' +
            Math.abs(totals[1] - totals[0]) +
            '. Explain any change in capacity.',
        );
    }
    const text = clean[i];
    const quantities = new Set(
      Array.from(text.matchAll(/(?<![.£$€\d])(\d+)\s+(?:seats?|tickets?|units?|resales?|sales)\b/gi), (m) =>
        Number(m[1]),
      ),
    );
    if (!quantities.size) for (const value of sales) quantities.add(value);
    for (const m of text.matchAll(
      /\b(?:gross(?:\s+(?:sales|revenue|receipts|income))?|revenue before fees)\s*[:=]?\s*([$£€])(\d+(?:\.\d+)?)/gi,
    )) {
      const candidates = prices.get(m[1]);
      if (
        candidates?.size === 1 &&
        quantities.size === 1 &&
        [...candidates][0] * [...quantities][0] !== Math.round(Number(m[2]) * 100)
      )
        issues.add(
          at + 'Gross sales disagree with the fixed price and quantity. Check the fees and net income too.',
        );
    }
    // Some fee rows give the gross base only as "fee on <gross>".
    for (const m of text.matchAll(
      /\b(?:card|transaction|processing) fees?\b.{0,75}?([$£€])\d+(?:\.\d+)?\s+on\s+\1(\d+(?:\.\d+)?)/gi,
    )) {
      const candidates = prices.get(m[1]);
      if (
        candidates?.size === 1 &&
        quantities.size === 1 &&
        [...candidates][0] * [...quantities][0] !== Math.round(Number(m[2]) * 100)
      )
        issues.add(
          at + 'The fee base disagrees with fixed-price sales. Check gross sales, fees and net income.',
        );
    }
    const tables = [...(p.tableData ? [p.tableData] : []), ...blocks.filter((b) => b.kind === 'table')];
    for (const t of tables) {
      if (t.rows.length < 3 || !/^grand total$|^total$/i.test(String(t.rows.at(-1)?.[0]).trim())) continue;
      if (t.rows.slice(0, -1).some((row) => /\b(?:subtotal|total)\b/i.test(String(row[0])))) continue;
      for (let j = 1; j < t.headers.length; j++) {
        if (/%|average|rate|ratio|price|per |median|index|balance|unique/i.test(t.headers[j])) continue;
        const cells = t.rows.map((row) =>
          String(row[j])
            .trim()
            .replace(/(?<=\d),(?=\d{3}\b)/g, ''),
        );
        if (
          !cells.every((v) => /^[$£€]?-?\d+(?:\.\d{1,2})?$/.test(v)) ||
          new Set(cells.map((v) => v.match(/^[$£€]/)?.[0])).size !== 1
        )
          continue;
        const values = cells.map((v) => Math.round(Number(v.replace(/^[$£€]/, '')) * 100));
        if (values.slice(0, -1).reduce((n, v) => n + v, 0) !== values.at(-1))
          issues.add(
            at +
              'Check the total in table column ' +
              (j + 1) +
              '. It differs from the sum of the displayed rows.',
          );
      }
    }
  }
  return [...issues];
}
