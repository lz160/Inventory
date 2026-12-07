import { parseInventoryWorkbook } from '../inventory/excelTemplate';
import { readReceivingWorkbook } from './receivingWorkbook';
import type { WorkbookJob } from './importWorkbook';

self.onmessage = ({ data }: MessageEvent<WorkbookJob>) => {
  try {
    const { buffer } = data;
    let result: ReturnType<typeof parseInventoryWorkbook> | string;
    if (data.kind === 'inventory') {
      result = parseInventoryWorkbook(buffer, data.options.categories, { includeCost: data.options.includeCost });
    } else {
      result = readReceivingWorkbook(buffer);
    }
    self.postMessage({ ok: true, result });
  } catch (error) {
    self.postMessage({ ok: false, message: error instanceof Error ? error.message : 'Excel 解析失败。' });
  }
};
