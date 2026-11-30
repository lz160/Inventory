import { importWorkbook } from '../excel/importWorkbook';
import type { Source } from './conversion';

type Reader = (path: string, options?: RequestInit) => Promise<string>;
type Word = { text: string; x: number; end: number; y: number };

function wordsToRows(words: Word[], lineTolerance: number, columnGap: number): string[][] {
  const lines: { y: number; words: Word[] }[] = [];
  for (const word of [...words].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = lines.at(-1);
    if (last && Math.abs(last.y - word.y) <= lineTolerance) last.words.push(word);
    else lines.push({ y: word.y, words: [word] });
  }
  return lines.map(({ words }) => {
    const cols: string[] = [];
    let end = -Infinity;
    for (const w of words.sort((a, b) => a.x - b.x)) {
      if (!cols.length || w.x - end > columnGap) cols.push(w.text);
      else cols[cols.length - 1] += ' ' + w.text;
      end = Math.max(w.end, end);
    }
    return cols;
  });
}

async function ocr(canvas: HTMLCanvasElement, api: Reader, signal: AbortSignal) {
  const base64 = canvas.toDataURL('image/jpeg', 0.86).split(',')[1];
  const text = await api('/api/supplier-import/ocr', {
    method: 'POST', body: JSON.stringify({ image: base64 }), signal,
  });
  const words = text.split(/\r?\n/).slice(1).flatMap((line): Word[] => {
    const cols = line.split('\t');
    if (cols[0] !== '5' || !cols[11]?.trim()) return [];
    const x = Number(cols[6]), y = Number(cols[7]), width = Number(cols[8]);
    return [{ text: cols[11], x, end: x + width, y }];
  });
  return wordsToRows(words, 13, 26);
}

export async function readDocument(file: File, api: Reader, signal: AbortSignal,
  progress: (value: string) => void, recovered: (source: Source) => void) {
  if (file.size > 24 * 1024 * 1024) throw new Error('单个文件上限为 24 MB。');
  signal.throwIfAborted();
  if (/\.xlsx?$/i.test(file.name)) {
    const sources = await importWorkbook('supplier', file, { filename: file.name }, signal);
    sources.forEach(recovered);
    return;
  }
  if (/\.pdf$/i.test(file.name)) {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 30) throw new Error('单次 PDF 最多处理 30 页，请拆分文件。');
      for (let i = 1; i <= pdf.numPages; i++) {
        signal.throwIfAborted();
        const label = `${file.name} · 第 ${i} 页`;
        progress(label);
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        const words = content.items.flatMap((item): Word[] => {
          if (!('str' in item) || !item.str.trim()) return [];
          const x = item.transform[4];
          return [{ text: item.str.trim(), x, end: x + item.width, y: -item.transform[5] }];
        });
        if (words.length >= 8) recovered({ name: label, rows: wordsToRows(words, 3, 13) });
        else {
          const original = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(2, 2400 / Math.max(original.width, original.height)) });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, viewport }).promise;
          const rows = await ocr(canvas, api, signal);
          recovered({ name: label, rows, scanned: true });
        }
        page.cleanup();
      }
    } finally {
      await task.destroy();
    }
    return;
  }
  if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw new Error('请选择 Excel、PDF、PNG、JPEG 或 WebP 文件。');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const rows = await ocr(canvas, api, signal);
    recovered({ name: file.name, rows, scanned: true });
  } finally {
    bitmap.close();
  }
}
