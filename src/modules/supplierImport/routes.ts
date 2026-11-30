import { spawn } from 'node:child_process';
import { Router } from 'express';
import sql from 'mssql';
import { getInventoryTable, getMssqlPool } from '../../core/db/pool';
import { asyncHandler, conflictError, sendSuccess, serverError, validationError } from '../../core/http/envelope';

let ocrBusy = false;
let translationBusy = false;
const referenceFeed = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
let cachedRates: { fetched: number; date: string; rates: Record<string, number> } | undefined;
function workerEnvironment(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: process.env.LANG,
    TESSDATA_PREFIX: process.env.TESSDATA_PREFIX,
    OMP_NUM_THREADS: '1',
    OMP_THREAD_LIMIT: '1',
  };
}
function recognize(image: Buffer) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('tesseract', ['stdin', 'stdout', '-l', process.env.IMS_OCR_LANGUAGES || 'eng', '--psm', '6', 'tsv'], {
      env: workerEnvironment(),
    });
    const parts: Buffer[] = [];
    let length = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), 25000);
    child.stdout.on('data', (part: Buffer) => {
      length += part.length;
      if (length > 2_000_000) child.kill('SIGKILL');
      else parts.push(part);
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => reject(serverError('服务器 OCR 暂不可用，请补录表格或上传 Excel。')));
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(parts).toString('utf8'));
      else reject(serverError('图片识别失败或超时，请使用清晰图片或手动补录。'));
    });
    child.stdin.end(image);
  });
}

function safeImageDimensions(image: Buffer): boolean {
  function fits(width: number, height: number) {
    return width > 0 && height > 0 && width <= 2400 && height <= 2400;
  }
  const png = image.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (png) {
    return image.length >= 24 && image.toString('ascii', 12, 16) === 'IHDR'
      && fits(image.readUInt32BE(16), image.readUInt32BE(20));
  }
  if (image[0] !== 255 || image[1] !== 216) return false;
  for (let p = 2; p + 4 <= image.length;) {
    if (image[p++] !== 255) return false;
    while (image[p] === 255) p++;
    if (p + 2 >= image.length) return false;
    const marker = image[p++];
    if (marker === 0xda || marker === 0xd9) return false;
    const size = image.readUInt16BE(p);
    if (size < 2 || p + size > image.length) return false;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return size >= 8 && fits(image.readUInt16BE(p + 5), image.readUInt16BE(p + 3));
    }
    p += size;
  }
  return false;
}

export function createSupplierImportRouter() {
  const router = Router();
  router.use((req, _res, next) => {
    const store = (req as typeof req & { storeSession?: { storeId: number } }).storeSession;
    if (!store || req.get('X-Store-Id') !== String(store.storeId)) {
      return next(conflictError('门店已切换，请刷新后重新打开货单转换。'));
    }
    next();
  });
  router.post('/prices', asyncHandler(async (req, res) => {
    const barcodes: unknown = req.body?.barcodes;
    if (!Array.isArray(barcodes) || barcodes.length > 2500 || barcodes.some((code) => typeof code !== 'string' || !/^\d{13}$/.test(code))) {
      throw validationError('请提交最多 2500 个 13 位条码。');
    }
    const unique = [...new Set(barcodes)] as string[];
    const matches = new Map<string, { barcode: string; price: number | null; name: string | null; ambiguous?: boolean }>();
    if (unique.length) {
      const pool = await getMssqlPool('sklad');
      for (let i = 0; i < unique.length; i += 500) {
        const query = pool.request();
        const params = unique.slice(i, i + 500).map((code, j) => {
          query.input('bc' + j, sql.VarChar(13), code);
          return '@bc' + j;
        });
        const { recordset } = await query.query<{ barcode: string; price: number | null; name: string | null }>(`
          SELECT TRIM(Barcode) AS barcode, Cena AS price, Nazov AS name
          FROM ${getInventoryTable()} WHERE TRIM(Barcode) IN (${params.join(',')})
        `);
        for (const row of recordset) {
          const previous = matches.get(row.barcode);
          if (previous && (previous.price !== row.price || previous.ambiguous)) {
            matches.set(row.barcode, { barcode: row.barcode, price: null, name: null, ambiguous: true });
          } else matches.set(row.barcode, row);
        }
      }
    }
    return sendSuccess(res, [...matches.values()]);
  }));

  router.post('/ocr', asyncHandler(async (req, res) => {
    const raw = req.body?.image;
    if (typeof raw !== 'string' || raw.length > 8_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
      throw validationError('请上传有效的 PNG 或 JPEG 页面。');
    }
    const image = Buffer.from(raw, 'base64');
    if (!safeImageDimensions(image)) throw validationError('请上传有效的 PNG 或 JPEG，每边最多 2400 像素。');
    if (ocrBusy || translationBusy) throw validationError('OCR 正在处理另一页，请稍后重试。');
    ocrBusy = true;
    try {
      return sendSuccess(res, await recognize(image));
    } finally {
      ocrBusy = false;
    }
  }));
  router.get('/rates', asyncHandler(async (_req, res) => {
    if (!cachedRates || Date.now() - cachedRates.fetched > 3600000) {
      try {
        const response = await fetch(referenceFeed, { signal: AbortSignal.timeout(5000), redirect: 'error' });
        if (!response.ok) throw new Error();
        const xml = await response.text();
        const date = xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
        const rates = Object.fromEntries(Array.from(xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g),
          ([, currency, rate]) => [currency, Number(rate)]));
        if (!date || !Object.keys(rates).length) throw new Error();
        cachedRates = { date, rates, fetched: Date.now() };
      } catch {
        throw serverError('暂时无法取得欧洲央行参考汇率，请手工输入。');
      }
    }
    return sendSuccess(res, { date: cachedRates.date, rates: cachedRates.rates });
  }));

  router.post('/translate', asyncHandler(async (req, res) => {
    const { language, names } = req.body ?? {};
    if (!['hu', 'cs', 'en', 'zh'].includes(language) || !Array.isArray(names) || !names.length || names.length > 30 ||
      names.some(name => typeof name !== 'string' || !name.trim() || name.length > 500)) {
      throw validationError('请先选择源语言，每批最多翻译 30 个品名。');
    }
    if (process.env.IMS_SUPPLIER_ARGOS !== '1') throw serverError('本地翻译尚未启用，可使用已记住的译名或手动修改。');
    if (translationBusy || ocrBusy) throw validationError('翻译正在处理另一批，请稍后重试。');
    translationBusy = true;
    try {
      const translated = await new Promise<string[]>((resolve, reject) => {
        const program = [
          'import json, sys',
          'from argostranslate import translate',
          'values = json.load(sys.stdin)',
          'print(json.dumps([translate.translate(name, values["language"], "sk") for name in values["names"]]))',
        ].join('\n');
        const child = spawn(process.env.IMS_SUPPLIER_PYTHON || 'python3', ['-c', program], { env: workerEnvironment() });
        let stdout = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
        child.stdout.setEncoding('utf8').on('data', (part: string) => {
          stdout += part;
          if (stdout.length > 60000) child.kill('SIGKILL');
        });
        child.stderr.resume();
        child.stdin.on('error', () => {});
        child.once('error', reject);
        child.once('close', (code) => {
          clearTimeout(timer);
          try {
            const result = JSON.parse(stdout);
            if (code !== 0 || !Array.isArray(result) || result.length !== names.length ||
              !result.every(name => typeof name === 'string' && name.trim())) throw new Error();
            resolve(result);
          } catch { reject(new Error()); }
        });
        child.stdin.end(JSON.stringify({ language, names }));
      }).catch(() => { throw serverError('本地翻译失败或未安装对应模型，已保留原品名。'); });
      return sendSuccess(res, translated);
    } finally {
      translationBusy = false;
    }
  }));
  return router;
}
