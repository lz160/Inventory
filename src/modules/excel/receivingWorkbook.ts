import * as XLSX from 'xlsx';
import { assertNotPurchaseAuditReport, parseImportedUnitPrice, POS_IMPORT_HEADERS, PURCHASE_IMPORT_HEADERS } from '../../utils/reconciliation';

const decimalNumber = /^[+-]?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i;

function readNumber(cell: XLSX.CellObject | undefined): number {
  return cell?.t === 'n' || cell?.t === 's' ? parseImportedUnitPrice(cell.v) ?? NaN : NaN;
}

function readUnitPrice(sheet: XLSX.WorkSheet, cell: XLSX.CellObject | undefined, row: number, priceColumn: number): number {
  const price = readNumber(cell);
  if (Number.isFinite(price)) return price;

  const formula = cell?.f ?? (cell?.t === 's' ? String(cell.v ?? '') : '');
  const match = /^=?ROUNDUP\s*\(\s*([^()]*)\)$/i.exec(formula.trim());
  if (!match) return NaN;

  // XLSX formulas normally use a decimal point and comma argument separator.
  // A formula pasted as text can use a decimal comma and semicolon instead.
  const separator = match[1].includes(';') ? ';' : ',';
  const [product, digits, extraArgument] = match[1].split(separator).map(part => part.trim());
  if (extraArgument !== undefined || !/^[+-]?\d+$/.test(digits ?? '') || Math.abs(Number(digits)) > 15) return NaN;

  const terms = product.split('*').map(part => part.trim());
  if (terms.length > 2) return NaN;
  const values = terms.map(term => {
    const number = separator === ';' ? term.replace(',', '.') : term;
    if (decimalNumber.test(number)) return Number(number);
    if (!/^\$?[A-Z]{1,3}\$?\d+$/i.test(term)) return NaN;

    const reference = XLSX.utils.decode_cell(term.replace(/\$/g, '').toUpperCase());
    if (reference.r !== row || reference.c === priceColumn) return NaN;
    return readNumber(sheet[XLSX.utils.encode_cell(reference)]);
  });
  const amount = values.length === 2 ? values[0] * values[1] : values[0];
  const scale = 10 ** Number(digits);
  // Excel retains 15 significant digits. Remove floating-point noise around rounding boundaries.
  return Math.sign(amount) * Math.ceil(Number((Math.abs(amount) * scale).toPrecision(15))) / scale;
}

export function readReceivingWorkbook(buffer: ArrayBuffer): string {
  const maxRows = 10_000;
  // Keep formula cells that have no cached value. SheetJS marks them as type 'z'.
  const book = XLSX.read(buffer, { type: 'array', sheets: 0, sheetRows: maxRows, sheetStubs: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  const bounds = sheet?.['!fullref'] ?? sheet?.['!ref'];
  if (!bounds) return '';

  const range = XLSX.utils.decode_range(bounds);
  if (range.e.r >= maxRows || range.e.c >= 80) throw new Error('Excel 行或列过多，请拆分后导入。');
  const getCell = (r: number, c: number): XLSX.CellObject | undefined => sheet[XLSX.utils.encode_cell({ r, c })];
  const header = (c: number) => String(getCell(range.s.r, c)?.v ?? '').trim();
  const shift = header(0) === '品名' ? -1 : 0;
  const priceColumn = 3 + shift;
  const comparisonColumn = priceColumn + 1;
  const hasComparisonColumn = header(comparisonColumn).toUpperCase() === 'X';
  const headers = shift ? POS_IMPORT_HEADERS : PURCHASE_IMPORT_HEADERS;
  const isPurchaseTemplate = headers.every((value, c) =>
    header(hasComparisonColumn && c >= comparisonColumn ? c + 1 : c) === value,
  );

  if (isPurchaseTemplate) {
    const costColumn = (hasComparisonColumn ? 9 : 8) + shift;
    const productColumns = (hasComparisonColumn ? [1, 2, 6, 8] : [1, 2, 5, 7]).map(column => column + shift);
    for (let r = range.s.r + 1; r <= range.e.r; r++) {
      // Ignore rows filled down with pricing or numbering formulas and no product.
      if (!productColumns.some(c => {
        const cell = getCell(r, c);
        return cell?.t !== 'z' && cell?.t !== 'e' && String(cell?.v ?? '').trim();
      })) {
        for (let c = range.s.c; c <= range.e.c; c++) delete sheet[XLSX.utils.encode_cell({ r, c })];
        continue;
      }

      const priceAddress = XLSX.utils.encode_cell({ r, c: priceColumn });
      const price = readUnitPrice(sheet, sheet[priceAddress], r, priceColumn);
      if (Number.isFinite(price)) sheet[priceAddress] = { t: 'n', v: price };
      else delete sheet[priceAddress];

      // A template can hide cost with ;;;, but the import needs the stored number.
      const cost = readNumber(getCell(r, costColumn));
      if (Number.isFinite(cost)) sheet[XLSX.utils.encode_cell({ r, c: costColumn })] = { t: 'n', v: cost };
    }

    if (hasComparisonColumn) {
      // The extra X column is only a comparison annotation, so remove it before standard import.
      for (let r = range.s.r; r <= range.e.r; r++) {
        for (let c = comparisonColumn; c < range.e.c; c++) {
          const address = XLSX.utils.encode_cell({ r, c });
          const next = getCell(r, c + 1);
          if (next) sheet[address] = next;
          else delete sheet[address];
        }
        delete sheet[XLSX.utils.encode_cell({ r, c: range.e.c })];
      }
      range.e.c--;
      sheet['!ref'] = XLSX.utils.encode_range(range);
    }
  }

  const text = XLSX.utils.sheet_to_csv(sheet, { FS: '\t', blankrows: false });
  assertNotPurchaseAuditReport(text.split(/\r?\n/, 1)[0]);
  return text;
}
