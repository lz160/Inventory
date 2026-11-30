import type { parseInventoryWorkbook } from '../inventory/excelTemplate';
import type { CategoryDef } from '../sales/category-rules';
import type { Source } from '../supplierImport/conversion';

export const MAX_WORKBOOK_BYTES = 24 * 1024 * 1024;

interface WorkbookJobOptions {
  receiving: { filename: string };
  supplier: { filename: string };
  inventory: { categories: CategoryDef[]; includeCost: boolean };
}

interface WorkbookResults {
  receiving: string;
  supplier: Source[];
  inventory: ReturnType<typeof parseInventoryWorkbook>;
}

type WorkbookKind = keyof WorkbookJobOptions;
export type WorkbookJob = {
  [Kind in WorkbookKind]: { kind: Kind; buffer: ArrayBuffer; options: WorkbookJobOptions[Kind] };
}[WorkbookKind];

export async function importWorkbook<Kind extends WorkbookKind>(
  kind: Kind, file: File, options: WorkbookJobOptions[Kind], signal?: AbortSignal,
): Promise<WorkbookResults[Kind]> {
  if (file.size > MAX_WORKBOOK_BYTES) throw new Error('Excel 文件超过 24 MB，请拆分后重试。');
  signal?.throwIfAborted();
  const buffer = await file.arrayBuffer();
  signal?.throwIfAborted();

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./workbook.worker.ts', import.meta.url), { type: 'module' });
    const timer = setTimeout(() => fail(new Error('Excel 解析超时，请拆分文件后重试。')), 15_000);
    const cancel = () => fail(signal?.reason);
    function cleanup() {
      worker.terminate();
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }) => {
      if (!data.ok) return fail(new Error(data.message));
      cleanup();
      resolve(data.result);
    };
    worker.onerror = () => fail(new Error('Excel 文件解析失败。'));
    worker.onmessageerror = () => fail(new Error('Excel 解析结果无法读取。'));
    worker.postMessage({ kind, buffer, options }, [buffer]);
  });
}
