import * as XLSX from 'xlsx';
import { parseInventoryWorkbook } from '../inventory/excelTemplate';
import { readWorkbook } from '../supplierImport/conversion';
import { assertNotPurchaseAuditReport } from '../../utils/reconciliation';
import type { WorkbookJob } from './importWorkbook';

function readReceivingWorkbook(buffer: ArrayBuffer): string {
  const maxRows = 10_000;
  const book = XLSX.read(buffer, { type: 'array', sheets: 0, sheetRows: maxRows });
  const sheet = book.Sheets[book.SheetNames[0]];
  const bounds = sheet?.['!fullref'] ?? sheet?.['!ref'];
  if (!bounds) return '';
  const range = XLSX.utils.decode_range(bounds);
  if (range.e.r >= maxRows || range.e.c >= 80) throw new Error('Excel 行或列过多，请拆分后导入。');
  const text = XLSX.utils.sheet_to_csv(sheet, { FS: '\t' });
  assertNotPurchaseAuditReport(text.split(/\r?\n/, 1)[0]);
  return text;
}

self.onmessage = ({ data }: MessageEvent<WorkbookJob>) => {
  try {
    const { buffer } = data;
    let result: ReturnType<typeof parseInventoryWorkbook> | ReturnType<typeof readWorkbook> | string;
    if (data.kind === 'supplier') {
      result = readWorkbook(buffer, data.options.filename);
    } else if (data.kind === 'inventory') {
      result = parseInventoryWorkbook(buffer, data.options.categories, { includeCost: data.options.includeCost });
    } else {
      result = readReceivingWorkbook(buffer);
    }
    self.postMessage({ ok: true, result });
  } catch (error) {
    self.postMessage({ ok: false, message: error instanceof Error ? error.message : 'Excel 解析失败。' });
  }
};
