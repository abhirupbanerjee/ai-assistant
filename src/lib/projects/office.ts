import ExcelJS from 'exceljs';
import AdmZip from 'adm-zip';
import { DOMParser } from '@xmldom/xmldom';
import { posix } from 'node:path';

// Use the original Office package, never the flattened PDF preview.
export function openPackage(bytes: Buffer) {
  const zip = new AdmZip(bytes);
  const files = zip.getEntries();
  if (files.length > 6000 || files.reduce((n, e) => n + e.header.size, 0) > 80 * 1024 * 1024)
    throw Error('Office package too large');
  return zip;
}
export function valueOf(cell: ExcelJS.CellValue): string {
  if (cell == null) return '';
  if (cell instanceof Date) return cell.toISOString();
  if (typeof cell !== 'object') return String(cell);
  if ('richText' in cell) return cell.richText.map((r) => r.text).join('');
  if ('hyperlink' in cell) return cell.text;
  if ('error' in cell) return cell.error;
  if ('formula' in cell || 'sharedFormula' in cell)
    return (
      '=' +
      ('formula' in cell ? cell.formula : 'shared ' + cell.sharedFormula) +
      ' → ' +
      (cell.result == null ? '[uncalculated]' : valueOf(cell.result))
    );
  return '';
}
// ExcelJS expects unprefixed spreadsheet elements. Work on a bounded copy
// of the package so the original source digest and coordinates stay intact.
export function workbookBytes(bytes: Buffer) {
  const zip = openPackage(bytes);
  let changed = false;
  for (const entry of zip.getEntries()) {
    if (!/^xl\/(?:worksheets\/sheet\d+|workbook|sharedStrings|styles)\.xml$/.test(entry.entryName)) continue;
    const xml = entry.getData().toString('utf8');
    const prefix = xml.match(
      /xmlns:([a-zA-Z_]\w*)=["']http:\/\/schemas.openxmlformats.org\/spreadsheetml\/2006\/main["']/,
    )?.[1];
    if (!prefix) continue;
    zip.updateFile(
      entry.entryName,
      Buffer.from(xml.replace(new RegExp('(<[/]?)' + prefix + ':', 'g'), '$1')),
    );
    changed = true;
  }
  return changed ? zip.toBuffer() : bytes;
}
export async function readWorkbook(bytes: Buffer) {
  openPackage(bytes);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(workbookBytes(bytes) as unknown as ExcelJS.Buffer);
  let cells = 0;
  return book.worksheets.map((sheet, i) => {
    const width = sheet.columnCount;
    cells += sheet.rowCount * width;
    if (width > 1024 || sheet.rowCount > 100000 || cells > 500000)
      throw Error('Workbook exceeds extraction limits');
    const rows: string[] = [];
    for (let n = 1; n <= sheet.rowCount; n++) {
      const row = sheet.getRow(n);
      rows.push(
        Array.from({ length: width }, (_, j) =>
          valueOf(row.getCell(j + 1).value).replace(/[\t\r\n]/g, ' '),
        ).join('\t'),
      );
    }
    return { pageNumber: i + 1, text: '[Sheet: ' + sheet.name + ']\n' + rows.join('\n') };
  });
}
export function readSlides(bytes: Buffer, visibleOnly = false) {
  const zip = openPackage(bytes);
  function xml(path: string) {
    const file = zip.getEntry(path);
    if (!file || file.header.size > 8 * 1024 * 1024) throw Error('Invalid presentation part');
    const raw = file.getData().toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw Error('Invalid XML');
    return new DOMParser().parseFromString(raw, 'application/xml');
  }
  function links(path: string) {
    const dir = posix.dirname(path);
    const rel = dir + '/_rels/' + posix.basename(path) + '.rels';
    if (!zip.getEntry(rel)) return [];
    return Array.from(xml(rel).getElementsByTagName('Relationship'))
      .filter((e) => e.getAttribute('TargetMode') !== 'External')
      .map((e) => ({
        id: e.getAttribute('Id'),
        type: e.getAttribute('Type') || '',
        file: posix.resolve('/', dir, e.getAttribute('Target') || '').slice(1),
      }));
  }
  const main = 'ppt/presentation.xml';
  const slides = links(main);
  const ids = Array.from(xml(main).getElementsByTagNameNS('*', 'sldId')).filter(
    (e) => (e.parentNode as Element | null)?.localName === 'sldIdLst',
  );
  if (!ids.length || ids.length > 500) throw Error('Invalid slide count');
  const text = (path: string) =>
    Array.from(xml(path).getElementsByTagNameNS('*', 'p'))
      .map((p) =>
        Array.from(p.getElementsByTagNameNS('*', 't'))
          .map((t) => t.textContent)
          .join(''),
      )
      .filter(Boolean)
      .join('\n');
  return ids.map((el, i) => {
    const item = slides.find((r) => r.id === el.getAttribute('r:id') && r.type.endsWith('/slide'));
    if (!item) throw Error('Missing slide');
    const parts = ['[Slide ' + (i + 1) + ']', text(item.file)];
    if (visibleOnly) return { pageNumber: i + 1, text: parts[1] };
    for (const link of links(item.file)) {
      if (link.type.endsWith('/notesSlide')) parts.push('Notes', text(link.file));
      if (link.type.endsWith('/chart'))
        parts.push(
          'Chart',
          Array.from(xml(link.file).getElementsByTagNameNS('*', 'v'))
            .map((v) => v.textContent)
            .join(' | '),
        );
    }
    return { pageNumber: i + 1, text: parts.join('\n') };
  });
}

export async function sheetRange(bytes: Buffer, sheet: string, cells = 'A1:H25') {
  openPackage(bytes);
  const match = /^([A-Z]{1,3})([1-9]\d{0,5})(?::([A-Z]{1,3})([1-9]\d{0,5}))?$/.exec(cells.toUpperCase());
  if (!match) throw Error('Expected A1:B8');
  const column = (s: string) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const left = column(match[1]),
    right = column(match[3] || match[1]),
    top = Number(match[2]),
    bottom = Number(match[4] || match[2]);
  if (
    left > right ||
    top > bottom ||
    right > 1024 ||
    bottom > 100000 ||
    (bottom - top + 1) * (right - left + 1) > 300
  )
    throw Error('Limit to 300 cells');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(workbookBytes(bytes) as unknown as ExcelJS.Buffer);
  const ws = book.getWorksheet(sheet);
  if (!ws) throw Error('Unknown worksheet');
  const values = [];
  for (let i = top; i <= bottom; i++)
    for (let j = left; j <= right; j++) {
      const cell = ws.getCell(i, j);
      const type = Object.entries(ExcelJS.ValueType).find(([, id]) => id === cell.type)?.[0] ?? 'Unknown';
      const v = cell.value;
      values.push({
        address: cell.address,
        type,
        value:
          type === 'Formula' ? (cell.result ?? null) : typeof v === 'object' && v !== null ? valueOf(v) : v,
        formula: type === 'Formula' ? cell.formula : undefined,
      });
    }
  if (JSON.stringify(values).length > 30000) throw Error('Use a smaller range');
  return { sheet: ws.name, cells, values };
}
