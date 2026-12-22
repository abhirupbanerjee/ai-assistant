import ExcelJS from 'exceljs';
import type { SheetDefinition } from '@/types/xlsx-gen';
import { review } from './agent';
import { pages } from './render';
import { facts } from './turn';

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw Error('Not numeric');
  return value;
}
const addr = /^[A-Y][1-9]\d{0,3}$/;
// No eval, external references or workbook macros. Evaluate only the supported
// subset. Excel still owns the live formulas when the user opens the workbook.
export function calculate(book: ExcelJS.Workbook, repairs?: string[]) {
  const cache = new Map<string, number>(),
    active = new Set<string>(),
    issues: string[] = [];
  let budget = 150000;
  function resolve(ws: ExcelJS.Worksheet, address: string): number {
    if (!addr.test(address) || --budget < 0 || active.size >= 80) throw Error();
    const key = ws.id + '!' + address;
    if (cache.has(key)) return cache.get(key)!;
    if (active.has(key)) throw Error();
    const cell = ws.findRow(Number(address.slice(1)))?.findCell(address.charCodeAt(0) - 64);
    if (!cell?.formula) return number(cell?.value);
    active.add(key);
    try {
      const f = cell.formula;
      if (f.length > 1000) throw Error();
      const lexer =
        /\s*((?:(?:'(?:[^']|'')+'|[A-Za-z_][\w.]*)!)?\$?[A-Y]\$?[1-9]\d{0,3}|\d+(?:\.\d+)?|[A-Z]+|[()+\-*/,:%])/iy;
      const tokens: string[] = [];
      while (lexer.lastIndex < f.length) {
        const m = lexer.exec(f);
        if (!m || tokens.length > 240) throw Error();
        tokens.push(m[1]);
      }
      let pos = 0;
      function take(x: string) {
        if (tokens[pos] === x) {
          pos++;
          return true;
        }
        return false;
      }
      function ref(raw: string) {
        const split = raw.lastIndexOf('!');
        const sheet =
          split < 0
            ? ws
            : book.worksheets.find(
                (s) =>
                  s.name.toLowerCase() ===
                  raw.slice(0, split).replace(/^'|'$/g, '').replaceAll("''", "'").toLowerCase(),
              );
        const cell = raw
          .slice(split + 1)
          .replaceAll('$', '')
          .toUpperCase();
        if (!sheet || !addr.test(cell)) throw Error();
        return { sheet, cell };
      }
      function atom(): number {
        if (take('-')) return -atom();
        if (take('+')) return atom();
        if (take('(')) {
          const n = expr();
          if (!take(')')) throw Error();
          return n;
        }
        const raw = tokens[pos++];
        if (!raw) throw Error();
        if (/^\d/.test(raw)) return number(Number(raw));
        if (!take('(')) {
          const r = ref(raw);
          return resolve(r.sheet, r.cell);
        }
        const values: number[] = [];
        do {
          if (tokens[pos + 1] === ':') {
            const a = ref(tokens[pos]);
            pos += 2;
            const end = tokens[pos++].replaceAll('$', '').toUpperCase();
            if (!addr.test(end)) throw Error();
            const y = Number(end.slice(1)),
              x = end.charCodeAt(0);
            if (y < Number(a.cell.slice(1)) || x < a.cell.charCodeAt(0)) throw Error();
            for (let row = Number(a.cell.slice(1)); row <= y; row++) {
              for (let col = a.cell.charCodeAt(0); col <= x; col++) {
                if (--budget < 0) throw Error();
                const id = String.fromCharCode(col) + row;
                const c = a.sheet.findRow(row)?.findCell(col - 64);
                if (c?.formula || typeof c?.value === 'number') values.push(resolve(a.sheet, id));
                else if (c?.value != null && typeof c.value === 'object') throw Error();
              }
            }
          } else values.push(expr());
        } while (take(','));
        if (!take(')') || values.length > 25000) throw Error();
        const sum = values.reduce((a, b) => a + b, 0);
        switch (raw.toUpperCase()) {
          case 'SUM':
            return sum;
          case 'AVERAGE':
            return number(sum / values.length);
          case 'COUNT':
            return values.length;
          case 'MIN':
            return number(Math.min(...values));
          case 'MAX':
            return number(Math.max(...values));
          case 'PRODUCT':
            return values.length ? values.reduce((a, b) => a * b, 1) : 0;
          case 'ABS':
            if (values.length === 1) return Math.abs(values[0]);
            break;
          case 'ROUND': {
            const [a, b] = values;
            if (values.length === 2 && Number.isInteger(b) && Math.abs(b) <= 10) {
              const shifted = Number(Math.abs(a) + 'e' + b);
              return number((Math.sign(a) * Math.round(shifted)) / 10 ** b);
            }
          }
        }
        throw Error();
      }
      function term() {
        let a = atom();
        if (take('%')) a /= 100;
        return number(a);
      }
      function product() {
        let a = term();
        for (;;) {
          if (take('*')) a *= term();
          else if (take('/')) a /= term();
          else return number(a);
        }
      }
      function expr() {
        let a = product();
        for (;;) {
          if (take('+')) a += product();
          else if (take('-')) a -= product();
          else return number(a);
        }
      }
      const value = expr();
      if (pos !== tokens.length) throw Error();
      cache.set(key, value);
      return value;
    } finally {
      active.delete(key);
    }
  }
  for (const ws of book.worksheets)
    ws.eachRow((row) =>
      row.eachCell((c) => {
        if (!c.formula) return;
        try {
          const result = resolve(ws, c.address);
          const cached = c.result;
          if (
            cached != null &&
            (typeof cached !== 'number' ||
              Math.abs(cached - result) >
                Number.EPSILON * Math.max(1, Math.abs(result), Math.abs(cached)) * 4)
          ) {
            repairs?.push(
              ws.name +
                '!' +
                c.address +
                ' cached result changed from ' +
                String(cached) +
                ' to ' +
                result +
                '.',
            );
          }
          c.value = { formula: c.formula, result };
        } catch {
          issues.push(
            ws.name + '!' + c.address + ' has an unsupported formula, circular dependency or invalid input.',
          );
        }
      }),
    );
  return issues;
}

export async function prepareWorkbook(bytes: Buffer, sheets: SheetDefinition[], correct = true) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  const issues: string[] = [],
    repairs: string[] = [];
  for (const [index, ws] of book.worksheets.entries()) {
    const definition = sheets[index];
    ws.pageSetup = {
      ...ws.pageSetup,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: '1:1',
      orientation: ws.columnCount > 5 ? 'landscape' : ws.pageSetup.orientation,
    };
    ws.columns.forEach((col, i) => {
      let width = col.width ?? 12;
      col.eachCell?.((cell) => {
        if (!cell.formula) width = Math.max(width, Math.min(55, cell.text.length + 3));
      });
      if (correct) col.width = width;
      if (definition.formatting?.headerStyle === 'bold') {
        const c = ws.getCell(1, i + 1);
        c.font = { ...c.font, color: { argb: 'FF1E3A5F' } };
      }
    });
    // Infer only a missing interior, same-row calculation with identical
    // neighbours, complete numeric operands and an explicitly derived header.
    if (definition.type !== 'template' && !/^(?:browser )?sources?$/i.test(ws.name)) {
      for (let col = 2; col <= ws.columnCount; col++) {
        const header = ws.getCell(1, col).text.trim();
        if (
          !/^(?:line total|total|amount|total cost|subtotal|revenue|margin|profit|net revenue)$/i.test(header)
        )
          continue;
        for (let r = 3; r < ws.rowCount; r++) {
          const cell = ws.getCell(r, col);
          if (cell.value !== null || ws.getCell(r, 1).value == null) continue;
          const previous = ws.getCell(r - 1, col).formula,
            next = ws.getCell(r + 1, col).formula;
          if (!previous || !next) continue;
          const m = /^([A-Y])(\d+)([+\-*/])([A-Y])(\d+)$/i.exec(previous);
          if (!m || Number(m[2]) !== r - 1 || Number(m[5]) !== r - 1) continue;
          const formula = (row: number) => m[1] + row + m[3] + m[4] + row;
          if (
            next !== formula(r + 1) ||
            ![m[1], m[4]].every((letter) => typeof ws.getCell(letter + r).value === 'number') ||
            (m[3] === '/' && ws.getCell(m[4] + r).value === 0)
          )
            continue;
          if (correct) {
            cell.value = { formula: formula(r) };
            repairs.push(ws.name + '!' + cell.address + ' missing formula replaced with =' + formula(r));
          } else issues.push('Missing formula at ' + ws.name + '!' + cell.address);
        }
      }
    }
    ws.eachRow((row, r) => {
      row.eachCell((c, column) => {
        if (!c.formula) return;
        if (r === 1 || definition.rows[r - 2]?.[column - 1] != null)
          issues.push(ws.name + '!' + c.address + ' formula overlaps a supplied value.');
        if (definition.formatting?.numberFormat) c.numFmt = definition.formatting.numberFormat;
        if (
          /[\[\]|\\]|:\/\//.test(c.formula) ||
          /(?:DDE|WEBSERVICE|HYPERLINK|RTD|CALL|REGISTER|EXEC|EVALUATE)\s*\(/i.test(c.formula)
        )
          throw Error('Unsafe spreadsheet formula.');
      });
      // Only a simple Total over an uninterrupted column, without subtotals,
      // is eligible for range repair. Never overwrite a literal input.
      if (
        r !== ws.rowCount ||
        r < 4 ||
        !/^grand total$|^total$/i.test(row.getCell(1).text.trim()) ||
        definition.type === 'template'
      )
        return;
      for (let col = 2; col <= ws.columnCount; col++) {
        const letter = String.fromCharCode(64 + col);
        const c = row.getCell(col);
        if (!c.formula || !new RegExp('^SUM\\(' + letter + '2:' + letter + '[0-9]+\\)$', 'i').test(c.formula))
          continue;
        const formula = 'SUM(' + letter + '2:' + letter + (r - 1) + ')';
        if (c.formula.toUpperCase() === formula) continue;
        const plain = definition.rows
          .slice(0, r - 2)
          .every((line) => typeof line[col - 1] === 'number' && !/total|balance/i.test(String(line[0])));
        if (
          plain &&
          correct &&
          definition.rows.length === r - 1 &&
          definition.rows[r - 2][col - 1] == null &&
          Number(c.formula.match(/(\d+)\)$/)?.[1]) < r - 1
        ) {
          repairs.push(
            ws.name + '!' + c.address + ' total range changed from =' + c.formula + ' to =' + formula,
          );
          c.value = { formula };
        } else issues.push('Confirm the total range in ' + ws.name + '!' + c.address);
      }
    });
  }
  issues.push(...calculate(book, repairs));
  const lines: string[] = [],
    computed: string[] = [];
  for (const ws of book.worksheets) {
    lines.push('Sheet ' + ws.name);
    ws.eachRow((row, r) => {
      let height = 1;
      const values: string[] = [];
      const formulas: string[] = [];
      for (let col = 1; col <= ws.columnCount; col++) {
        const cell = row.getCell(col);
        if (cell.formula) formulas.push(cell.address + '=' + cell.formula);
        const v = cell.formula ? cell.result : cell.value;
        if (correct && r > 1 && typeof v === 'number' && (!cell.numFmt || cell.numFmt === 'General')) {
          const heading = ws.getCell(1, col).text;
          const currency = heading.match(/[£$€]/)?.[0];
          if (currency) cell.numFmt = '"' + currency + '"#,##0.00';
          else if (/%/.test(heading) && Math.abs(v) < 1 && cell.formula?.includes('/')) cell.numFmt = '0.00%';
        }
        const text =
          typeof v === 'number' && cell.numFmt?.includes('%')
            ? Number((v * 100).toPrecision(12)) + '%'
            : typeof v === 'number'
              ? (cell.numFmt?.match(/[£$€]/)?.[0] ?? '') + String(v)
              : String(v ?? '');
        if (/^#(?:REF!|DIV\/0!|VALUE!|N\/A|NAME\?|NUM!|NULL!)/.test(text))
          issues.push('Cell error at ' + ws.name + '!' + cell.address);
        values.push(text);
        if (correct) {
          const width = ws.getColumn(col).width ?? 12;
          cell.alignment = { ...cell.alignment, vertical: 'middle', wrapText: true };
          height = Math.max(
            height,
            text
              .split('\n')
              .reduce((n, s) => n + Math.max(1, Math.ceil(s.length / Math.max(width - 3, 4))), 0),
          );
        }
      }
      if (correct) row.height = Math.max(row.height ?? 0, Math.min(400, 17 * height + 5));
      lines.push(values.join('\t'));
      if (
        r > 1 &&
        values.length === 2 &&
        row.getCell(2).formula &&
        typeof row.getCell(2).result === 'number' &&
        !row.getCell(1).formula &&
        !/^(?:browser )?sources?$/i.test(ws.name)
      )
        computed.push(values.join('\t'));
      if (formulas.length) lines.push('Formulas row ' + r + ' ' + formulas.join('; '));
    });
  }
  book.calcProperties.fullCalcOnLoad = true;
  const buffer = Buffer.from(await book.xlsx.writeBuffer());
  return {
    buffer,
    sheets,
    calculated: facts(computed.join('\n')),
    text: lines.join('\n'),
    issues,
    repairs,
    fileSize: buffer.length,
    sheetCount: sheets.length,
  };
}

export async function reviewedWorkbook(title: string, sheets: SheetDefinition[], organizationName: string) {
  const { generateXlsx } = await import('../xlsxgen/xlsx-builder');
  const { getPolicy } = await import('./config');
  const policy = await getPolicy();
  const build = async (defs: SheetDefinition[]) =>
    prepareWorkbook(
      (await generateXlsx({ filename: title, sheets: defs, organizationName })).buffer,
      defs,
      policy.enabled && policy.autoCorrect && policy.cycles > 0,
    );
  const original = await build(sheets);
  return review({
    format: 'xlsx',
    title,
    original,
    initialRepairs: original.repairs,
    inspect: async (item, signal) => {
      const view = await pages(item.buffer, 'xlsx', signal);
      return {
        ...view,
        calculated: item.calculated,
        text: item.text,
        issues: [...item.issues, ...view.issues],
      };
    },
    repair: async (current, edits) => {
      const defs = structuredClone(current.sheets);
      for (const e of edits) {
        if (e.op !== 'width') throw Error();
        const sheet = defs.find((d) => d.name === e.sheet);
        if (!sheet || e.column.charCodeAt(0) - 65 >= sheet.headers.length) throw Error();
        sheet.columnWidths = { ...sheet.columnWidths, [e.column]: e.width };
      }
      return build(defs);
    },
  });
}
