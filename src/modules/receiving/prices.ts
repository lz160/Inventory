import type { Express, RequestHandler } from 'express';
import sql from 'mssql';
import { getInventoryTable, getMssqlPool } from '../../core/db/pool';
import { apiErrorMiddleware, asyncHandler, conflictError, sendSuccess, validationError } from '../../core/http/envelope';
import type { ReceivingPriceQuote } from './types';

export async function lookupReceivingPrices(barcodes: string[]): Promise<Map<string, ReceivingPriceQuote>> {
  const unique = [...new Set(barcodes)];
  const matches = new Map<string, ReceivingPriceQuote>();
  if (!unique.length) return matches;

  const pool = await getMssqlPool('sklad');
  const table = getInventoryTable();
  for (let i = 0; i < unique.length; i += 500) {
    const query = pool.request();
    const params = unique.slice(i, i + 500).map((code, j) => {
      query.input('bc' + j, sql.VarChar(13), code);
      return '@bc' + j;
    });
    const { recordset } = await query.query<ReceivingPriceQuote>(`
      SELECT TRIM(Barcode) AS barcode,
        CASE WHEN COUNT(Cena) = COUNT(*) AND MIN(Cena) = MAX(Cena) THEN MIN(Cena) END AS price,
        CASE WHEN COUNT(*) = 1 THEN MAX(Surplus) END AS quantity
      FROM ${table} WHERE TRIM(Barcode) IN (${params.join(',')})
      GROUP BY TRIM(Barcode)
    `);
    for (const quote of recordset) matches.set(quote.barcode, quote);
  }
  return matches;
}

export function mountReceivingPrices(app: Express, auth: RequestHandler[]) {
  app.post('/api/receiving/prices', ...auth, asyncHandler(async (req, res) => {
    const store = (req as typeof req & { storeSession?: { storeId: number } }).storeSession;
    if (!store || req.get('X-Store-Id') !== String(store.storeId)) throw conflictError('门店已切换，请重新导入。');
    const barcodes: unknown = req.body?.barcodes;
    if (!Array.isArray(barcodes) || barcodes.length > 2500 || barcodes.some((code) => typeof code !== 'string' || !/^\d{1,13}$/.test(code))) {
      throw validationError('请提交最多 2500 个数字条码。');
    }
    const matches = await lookupReceivingPrices(barcodes);
    return sendSuccess(res, [...matches.values()]);
  }), apiErrorMiddleware);
}
