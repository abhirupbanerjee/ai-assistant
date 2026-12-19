import {workbookBytes} from './office';
import ExcelJS from 'exceljs';
import { type Solution, validateSolution, formula } from './model';
import { SiteError } from '../site-hosting/policy';
import { openPackage } from './office';

const tables = {
  Metrics: ['id', 'name', 'op', 'fields', 'unit', 'view', 'owner', 'decision', 'threshold', 'action'],
  Fields: ['id', 'dataset', 'name', 'unit', 'mapping', 'validation'],
  Datasets: ['id', 'name', 'source', 'grain', 'keys', 'related', 'refresh'],
  Sources: ['id', 'origin', 'owner', 'frequency', 'classification', 'asOf', 'applicability', 'status'],
  Components: ['id', 'name', 'boundary'],
  Flows: ['from', 'to', 'interface', 'state'],
  Rows: ['entity', 'period', 'values', 'evidence'],
  Actions: ['id', 'entity', 'period', 'kind', 'owner', 'task', 'due', 'asOf', 'evidence', 'critical'],
  Filings: ['entity', 'period', 'name', 'due', 'received', 'disputed'],
  Tests: ['metric', 'entity', 'period', 'expected'],
};
const structured = ['fields', 'keys', 'related', 'values'];
export async function workbook(s: Solution) {
  const book = new ExcelJS.Workbook();
  const meta: Record<string, unknown> = { ...s };
  function sheet(name: string, columns: string[], rows: unknown[][]) {
    const ws = book.addWorksheet(name, { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] });
    ws.addRow(columns);
    for (const row of rows) ws.addRow(row.map((v) => (typeof v === 'object' ? JSON.stringify(v) : v)));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: columns.length } };
    ws.columns.forEach((c, i) => {
      c.width = i === 0 ? 22 : 34;
      c.alignment = { vertical: 'top', wrapText: true };
    });
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF075662' } };
  }
  for (const [name, cols] of Object.entries(tables)) {
    const key = name.toLowerCase();
    const rows = meta[key] as Record<string, unknown>[];
    sheet(
      name,
      cols,
      rows.map((r) => cols.map((c) => r[c])),
    );
    delete meta[key];
  }
  sheet(
    'Design',
    ['property', 'value'],
    Object.entries(meta).map(([k, v]) => [k, JSON.stringify(v)]),
  );
  sheet(
    'Views',
    ['view', 'KPI', 'calculation (derived)', 'decision', 'owner', 'action'],
    s.metrics.map((m) => [m.view, m.id, formula(m), m.decision, m.owner, m.action]),
  );
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function importWorkbook(bytes: Buffer) {
  try {
    openPackage(bytes);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(workbookBytes(bytes) as unknown as ExcelJS.Buffer);
    const value: Record<string, unknown> = Object.create(null);
    function rows(name: string, cols: string[]) {
      const ws = book.getWorksheet(name);
      if (
        !ws ||
        ws.rowCount > 2001 ||
        ws.columnCount !== cols.length ||
        cols.some((c, i) => ws.getCell(1, i + 1).value !== c)
      )
        throw new SiteError('Expected project template sheet and headers for ' + name);
      return Array.from({ length: ws.rowCount - 1 }, (_, i) =>
        cols.map((c, j) => {
          const cell = ws.getCell(i + 2, j + 1);
          const v = cell.value;
          if (v == null) return undefined;
          if (typeof v === 'object')
            throw new SiteError('Use literal inputs at ' + name + '!' + cell.address);
          return structured.includes(c) ? JSON.parse(String(v)) : v;
        }),
      );
    }
    for (const [key, v] of rows('Design', ['property', 'value'])) value[key] = JSON.parse(v);
    for (const [name, columns] of Object.entries(tables))
      value[name.toLowerCase()] = rows(name, columns).map((row) =>
        Object.fromEntries(columns.map((c, i) => [c, row[i]])),
      );
    return validateSolution(value);
  } catch (e) {
    if (e instanceof SiteError) throw e;
    throw new SiteError('Invalid design workbook. Check values and JSON columns.');
  }
}
