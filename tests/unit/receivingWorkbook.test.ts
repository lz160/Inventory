import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { readReceivingWorkbook } from '../../src/modules/excel/receivingWorkbook';
import { parseImportText, PURCHASE_IMPORT_HEADERS } from '../../src/utils/reconciliation';

function workbook(
  price: XLSX.CellObject | undefined,
  cost: number,
  withComparisonColumn = false,
  editSheet?: (sheet: XLSX.WorkSheet) => void,
): ArrayBuffer {
  const headers = [...PURCHASE_IMPORT_HEADERS];
  const item: (string | number | null)[] = [1, 'Sklenený pohár', '水杯', null, 2.10, '0012345678901', 2, 'SKU', cost, 'Supplier'];
  if (withComparisonColumn) {
    headers.splice(4, 0, 'X');
    item.splice(4, 0, 4.25);
  }
  const sheet = XLSX.utils.aoa_to_sheet([headers, item]);
  if (price) sheet.D2 = price;
  sheet[withComparisonColumn ? 'J2' : 'I2'].z = ';;;';
  editSheet?.(sheet);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '货单');
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' });
}

test('reads an uncached ROUNDUP price and hidden cost from a standard purchase workbook', () => {
  const [item] = parseImportText(readReceivingWorkbook(workbook({ t: 'n', f: 'ROUNDUP($I2*2.46,1)' }, 1.05)));
  assert.equal(item.unitPrice, 2.6);
  assert.equal(item.unitPrice2, 1.05);
  assert.equal(item.barcode, '0012345678901');
});

test('accepts a legacy X column and resolves its original J cost reference', () => {
  const [item] = parseImportText(readReceivingWorkbook(workbook({ t: 'n', f: 'ROUNDUP(J2*2.46,1)' }, 1.05, true)));
  assert.equal(item.unitPrice, 2.6);
  assert.equal(item.unitPrice2, 1.05);
  assert.equal(item.discountPrice, 2.1);
  assert.equal(item.barcode, '0012345678901');
  assert.equal(item.supplier, 'Supplier');
});

test('handles a coefficient before the reference and rounds negative values away from zero', () => {
  const [item] = parseImportText(readReceivingWorkbook(workbook({ t: 'n', f: 'ROUNDUP(.5*I$2,1)' }, -2.05)));
  assert.equal(item.unitPrice, -1.1);
});

test('uses stored formula results, including genuine zero', () => {
  const [item] = parseImportText(readReceivingWorkbook(workbook({ t: 'n', f: 'SUM(I2*8)', v: 0 }, 1.05)));
  assert.equal(item.unitPrice, 0);
});

function workbookWithPriceXml(type: string, value: string): ArrayBuffer {
  // Replace the writer's cell markup to exercise how different XLSX producers encode uncached formulas.
  const source = workbook({ t: 'n', v: 1 }, 1.05);
  const zip = XLSX.CFB.read(new Uint8Array(source), { type: 'array' });
  const worksheetPath = '/xl/worksheets/sheet1.xml';
  const worksheet = XLSX.CFB.find(zip, worksheetPath);
  assert.ok(worksheet);
  const xml = Buffer.from(worksheet.content).toString('utf8');
  assert.match(xml, /<c r="D2"[^>]*>.*?<\/c>/);
  const changed = xml.replace(/<c r="D2"[^>]*>.*?<\/c>/,
    `<c r="D2"${type}><f>roundup(I2*2.215;1)</f>${value}</c>`);
  XLSX.CFB.utils.cfb_add(zip, worksheetPath, Buffer.from(changed));
  return Uint8Array.from(XLSX.CFB.write(zip, { fileType: 'zip', type: 'array' })).buffer;
}

test('reads ROUNDUP when uncached numeric XLSX cells explicitly omit the cached value', () => {
  for (const [type, value] of [[' t="n"', '<v></v>'], [' t="n"', ''], ['', '<v></v>'], ['', '']]) {
    const [item] = parseImportText(readReceivingWorkbook(workbookWithPriceXml(type, value)));
    assert.equal(item.unitPrice, 2.4);
  }
});

test('distinguishes an actual cached zero from an uncached XLSX price', () => {
  for (const type of [' t="n"', '']) {
    const [item] = parseImportText(readReceivingWorkbook(workbookWithPriceXml(type, '<v>0</v>')));
    assert.equal(item.unitPrice, 0);
  }
});

test('reads text prices and localized ROUNDUP formulas with decimal commas', () => {
  const [price] = parseImportText(readReceivingWorkbook(workbook({ t: 's', v: '2,50 €' }, 1.05)));
  assert.equal(price.unitPrice, 2.5);
  const [formula] = parseImportText(readReceivingWorkbook(workbook({ t: 's', v: '=ROUNDUP(I2*2,46;1)' }, 1.05)));
  assert.equal(formula.unitPrice, 2.6);
});

test('reads ROUNDUP with a direct same-row price reference', () => {
  const [item] = parseImportText(readReceivingWorkbook(workbook({ t: 'n', f: 'ROUNDUP($I2,1)' }, 1.05)));
  assert.equal(item.unitPrice, 1.1);
});

test('uses the stored value of a cost formula referenced by ROUNDUP', () => {
  const [item] = parseImportText(readReceivingWorkbook(workbook({ t: 'n', f: 'ROUNDUP(I2*2.46,1)' }, 1.05, false, sheet => {
    sheet.I2.f = 'SUM(1,0.05)';
  })));
  assert.equal(item.unitPrice, 2.6);
  assert.equal(item.unitPrice2, 1.05);
});

test('leaves unavailable prices blank and skips template rows with no product identity', () => {
  const price = { t: 'n', f: 'ROUNDUP(I3*2.46,1)' } as const;
  const text = readReceivingWorkbook(workbook(price, 1.05, false, sheet => {
    sheet.A3 = { t: 'n', f: 'ROW()-1', v: 2 };
    sheet.D3 = { t: 'n', f: 'ROUNDUP(I3*2.46,1)', v: 0 };
    sheet.J3 = { t: 's', v: 'Supplier' };
    sheet['!ref'] = 'A1:J3';
  }));
  const lines = text.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.equal(lines[1].split('\t')[3], '');
  assert.equal(readReceivingWorkbook(workbook(undefined, 1.05)).split(/\r?\n/)[1].split('\t')[3], '');
  const [item] = parseImportText(text, { allowMissingUnitPrice: true });
  assert.equal(item.unitPrice, null);
  assert.equal(item.barcode, '0012345678901');
});
