import { workbookBytes } from './office';
import ExcelJS from 'exceljs';
import { openPackage, valueOf } from './office';
import { SiteError } from '../site-hosting/policy';
import { formula, type Solution } from './model';

export type Meaning = {
  name: string;
  unit: string;
  rule: string;
  owner: string;
  grain: string;
  inputs: string[];
  coverage: string;
  columns: Record<string, string>;
  business?: {
    version: number;
    source: string;
    digest: string;
    location: string;
    rule: string;
    inputs: string[];
  };
  executable?: { design: number; metric: string; fields?: string[] };
};
export type Candidate = { alias: string; kind: string; location: string; body: Meaning };
export const keyOf = (v: string) => v.trim().toUpperCase();
const sheets: Record<string, [string, string, string]> = {
  'kpi definitions': ['metric', 'ID', 'Proposed measure'],
  measures: ['metric', 'ID', 'Dashboard label'],
  roles: ['role', 'Role code', 'User view'],
  views: ['view', 'View ID', 'Role'],
  datasets: ['dataset', 'ID', 'Logical dataset'],
  fields: ['field', 'Dataset', 'Field / expression'],
  'register map': ['coverage', 'Register ID', 'Reporting item'],
  sources: ['source', 'Source ID', 'Authority / source'],
  'submissions to gbb': ['obligation', 'ID', 'Report or notice'],
  'submissions by gbb': ['obligation', 'ID', 'Output'],
  'other reporting routes': ['obligation', 'ID', 'Route / record'],
};
// An obligation lists proposed KPI consumers. Treating those as inputs
// makes every metric sharing the obligation depend on all the others.
// Apply this on reads too, preserving immutable, previously imported rows.
export function upstream(inputs: string[], columns: Record<string, string>) {
  const consumers = [columns?.['Proposed KPI'], columns?.['KPI IDs']]
    .join(' ')
    .toUpperCase()
    .match(/\bK\d{2}\b/g);
  return consumers ? inputs.filter((id) => !consumers.includes(keyOf(id))) : inputs;
}

// Formula strings and cached values are evidence only. Never evaluate sheet content.
export type SheetReport = { sheet: string; mapping: string; count: number; duplicates: number };
export async function catalogue(bytes: Buffer, report: SheetReport[] = []): Promise<Candidate[]> {
  openPackage(bytes);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(workbookBytes(bytes) as unknown as ExcelJS.Buffer);
  const entries: Candidate[] = [];
  let budget = 0;
  for (const sheet of book.worksheets) {
    const label = sheet.name.trim().toLowerCase();
    const firstPair = [1, 2].map((i) => valueOf(sheet.getCell(1, i).value).trim());
    const spec = Object.hasOwn(sheets, label)
      ? sheets[label]
      : Object.values(sheets).find(
          ([kind, id, name]) => kind === 'obligation' && firstPair[0] === id && firstPair[1] === name,
        );
    const summary = {
      sheet: sheet.name,
      mapping: spec?.[0] ?? 'Skipped · unrecognised headers',
      count: 0,
      duplicates: 0,
    };
    report.push(summary);
    if (!spec) continue;
    const [kind, first, second] = spec;
    const width = sheet.columnCount;
    if (width > 80 || sheet.rowCount > 3000)
      throw new SiteError('Catalogue sheet exceeds import limits.', 400);
    const headers = Array.from({ length: width }, (_, i) => valueOf(sheet.getCell(1, i + 1).value).trim());
    if (headers[0] !== first || headers[1] !== second)
      throw new SiteError('Check the ID and label headers on ' + sheet.name + '.', 400);
    for (let n = 2; n <= sheet.rowCount; n++) {
      const row = sheet.getRow(n);
      const values = headers.map((_, i) => valueOf(row.getCell(i + 1).value).trim());
      if (!values.some(Boolean)) continue;
      const [id, label] = values;
      if (!id || !label || !/^[-\w.]{1,64}$/.test(id) || values.some((v) => v.length > 4096))
        throw new SiteError('Check ' + sheet.name + ' row ' + n + '.', 400);
      const columns = Object.fromEntries(headers.map((h, i) => [h || String(i + 1), values[i]]));
      const alias = keyOf(kind === 'field' ? id + '.' + label : kind === 'coverage' ? 'MAP.' + id : id);
      const coverage =
        columns['Verification boundary'] ||
        columns['Preview alignment'] ||
        columns['Interpretation / limitation'] ||
        'Definition only';
      const inputs = [
        ...new Set(
          [
            ...(kind === 'field' || kind === 'coverage' ? [id] : []),
            ...(kind === 'view' ? [label] : []),
            ...(Object.entries(columns)
              .filter(
                ([h, v]) =>
                  !(kind === 'obligation' && h === 'Dataset') &&
                  !(h === 'Period / scope' && /same cohort/i.test(v)),
              )
              .map(([, v]) => v)
              .join(' ')
              .match(
                /\b(?:D\d{2}(?:\.[a-zA-Z0-9_]+)?|K\d{2}|M\d{2}|S\d{2}|IN\d{2}|OUT\d{2}|R\d{2}|RT\d{2})\b/g,
              ) ?? []),
          ]
            .map(keyOf)
            .filter((s) => s !== alias),
        ),
      ];
      const body: Meaning = {
        name: kind === 'view' ? values[2] || label : label,
        unit: columns.Unit || '',
        rule:
          columns['Calculation / inclusion rule'] ||
          columns['Calculation or display rule'] ||
          columns['Trigger / timing'] ||
          columns['Meaning / validation'] ||
          columns['Business meaning'] ||
          '',
        owner:
          columns['Proposed owner / view'] || columns['Proposed steward'] || columns['Assigned owner'] || '',
        grain:
          columns['Synthetic grain'] || columns['One row or object per'] || columns['Period / scope'] || '',
        coverage,
        columns,
        inputs: upstream(inputs, columns),
      };
      const location = sheet.name + '!A' + n + ':' + row.getCell(width).address;
      budget += JSON.stringify(body).length;
      if (entries.length >= 1500 || budget > 1500000)
        throw new SiteError('Split the catalogue into smaller workbooks.', 400);
      if (entries.some((x) => x.alias === alias)) summary.duplicates++;
      summary.count++;
      entries.push({ alias, kind, body, location });
    }
  }
  if (!entries.length) throw new SiteError('No recognised register or catalogue worksheets.', 400);
  return entries;
}

export function designTerms(model: Solution, design: number): Candidate[] {
  return model.metrics.map((metric, i) => ({
    alias: keyOf(metric.id),
    kind: 'metric',
    location: 'Metrics!A' + (i + 2) + ':J' + (i + 2),
    body: {
      name: metric.name,
      unit: metric.unit,
      rule: formula(metric),
      owner: metric.owner,
      grain: model.periods.join(', '),
      inputs: metric.fields.map(keyOf),
      coverage: 'Executable',
      columns: { view: metric.view, decision: metric.decision, action: metric.action },
      executable: { design, metric: metric.id, fields: metric.fields },
    },
  }));
}
export function affectedAliases(rows: Pick<Candidate, 'alias' | 'body'>[], seeds: string[]) {
  const affected = new Set(seeds.map(keyOf));
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows)
      if (
        !affected.has(row.alias) &&
        upstream(row.body.inputs, row.body.columns).some((id) => affected.has(keyOf(id)))
      ) {
        affected.add(row.alias);
        changed = true;
      }
  }
  return affected;
}
