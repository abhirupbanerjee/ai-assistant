import type { Solution } from './model';
import { formula } from './model';

// The workbook importer requires exact column order and preserves row order.
// Cite actual worksheet coordinates. Only reduce the projection if all
// records for the requested period fit. Otherwise use normal source reads.
export function metricFacts(model: Solution, query: string) {
  const text = query.toLowerCase();
  const tokens = new Set(text.match(/[a-z][a-z0-9_]*/g));
  const matched = model.metrics.filter(
    (m) => tokens.has(m.id.toLowerCase()) || (m.name.length >= 5 && text.includes(m.name.toLowerCase())),
  );
  const short = text.match(/\bq[1-4]\b(?!\s+\d{4})/g) ?? [];
  const periods = model.periods.filter(
    (p) => text.includes(p.toLowerCase()) || short.some((q) => p.toLowerCase().startsWith(q + ' ')),
  );
  if (!matched.length || matched.length > 3 || periods.length !== 1) return;
  const fields = [...new Set(matched.flatMap((m) => m.fields))];
  if (!fields.length || matched.some((m) => !['ratio', 'sum', 'max', 'mean', 'gap'].includes(m.op))) return;
  const rows = model.rows.flatMap((r, i) =>
    r.period === periods[0]
      ? [[`Rows!A${i + 2}:D${i + 2}`, r.entity, ...fields.map((f) => r.values[f] ?? null), r.evidence]]
      : [],
  );
  if (rows.length !== model.entities.length) return;
  const facts = {
    period: periods[0],
    batch: model.batches?.find((b) => b.period === periods[0]),
    metrics: matched.map((m) => {
      const n = model.metrics.indexOf(m) + 2;
      return { range: `Metrics!A${n}:E${n}`, id: m.id, name: m.name, unit: m.unit, calculation: formula(m) };
    }),
    columns: ['range', 'entity', ...fields, 'evidence'],
    rows,
    checks: model.tests.flatMap((t, i) =>
      t.period === periods[0] && matched.some((m) => m.id === t.metric)
        ? [{ range: `Tests!A${i + 2}:D${i + 2}`, metric: t.metric, entity: t.entity, expected: t.expected }]
        : [],
    ),
  };
  if (JSON.stringify(facts).length <= 2400) return facts;
}

// Only narrow tool schemas for an explicit private, read-only question.
// Never limit actions, generation, named tools or mixed-source workflows.
export function projectLookupOnly(q: string) {
  return (
    /\b(?:using|use|from|based on|consult|search)\s+only\s+(?:(?:this|the|our|my)\s+)?(?:private\s+)?project\b|\b(?:this|our|my) (?:private )?project only\b/i.test(
      q,
    ) &&
    /\b(?:what|which|who|when|where|how|compare|identify|calculate|summarize|find|recall|explain|list|show)\b/i.test(
      q,
    ) &&
    !/(?:@|\/[a-z]|\b(?:put|add|convert|translate|email|share|post|draft|upload|extract|xls[x]?|pptx?|docx?|csv|build|create|generate|make|write|publish|produce|prepare|update|edit|change|save|export|download|attach|send|schedule|delete|run|code execution|chart|plot|visuali[sz]e|draw|render|open|site|website|dashboard|agent|bot|browser|connector|tool|presentation|slides?|deck|powerpoint|pdf|document|report|diagram|image|audio|video|python|web search|internet|online|external|search the web)\b)/i.test(
      q,
    )
  );
}
export function lookupTools<T extends { function: { name: string } }>(tools: T[]) {
  const reads = tools.filter((t) =>
    /^(kb_(read|search|summary)|request_clarification|aggregate_data|code_analysis|calculator|data_analysis)$/.test(
      t.function.name,
    ),
  );
  return reads.some((t) => t.function.name === 'kb_read') &&
    reads.some((t) => t.function.name === 'kb_search')
    ? reads
    : tools;
}

// Keep addresses, cell types, formulae and cached values intact while sharing
// the column names once across the result. Existing APIs still return objects.
export function compactCells<
  T extends { values: { address: string; type: string; value: unknown; formula?: string }[] },
>(data: T) {
  const { values, ...meta } = data;
  return {
    ...meta,
    columns: ['address', 'type', 'value', 'formula'],
    values: values.map((c) => [c.address, c.type, c.value, c.formula ?? null]),
  };
}
