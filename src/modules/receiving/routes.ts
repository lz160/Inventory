import sql from 'mssql';
import { createHash } from 'node:crypto';
import { Router, type Response } from 'express';
import { canDeleteReceivingOrder, canViewCostAndMargin, hasPermission } from '../../core/auth/permissions';
import { getHostedStorePool } from '../../core/db/hostedSql';
import { getInventoryTable, validateMssqlConfig } from '../../core/db/pool';
import { AppError, asyncHandler, conflictError, forbiddenError, notFoundError, sendSuccess, serverError, validationError } from '../../core/http/envelope';
import type { StoreSessionInfo, UserSessionInfo } from '../../core/db/metaStore';
import { exportToAuditResultXlsx, exportToPosImportXlsx } from '../../utils/reconciliation';
import { lookupReceivingPrices } from './prices';
import { resolveReceivingCategory, type ReceivingCategoryLookupRow } from './categories';
import { receivingPayloadForRole, type ReceivingPayload } from './visibility';
import {
  changeReceivingLine, commitReceivingArrival, commitReceivingLineToStore, confirmPendingReceivingOrder, deletePendingReceivingOrder,
  deleteReceivingOrder, importReceivingOrder, listPendingReceivingOrders, listReceivingOrders, recordReceivingStoreFailure, setReceivingOrderDirectImport, stageReceivingOrder,
} from './repository';
import { applyReceivingStoreApplication, importReceivingLineToStore, preflightReceivingStoreApplication, preflightReceivingStoreImport } from './storeImport';
import {
  receivingId, receivingVersion, validatePendingReceivingConfirmation, validatePendingReceivingImport,
  validateReceivingArrival, validateReceivingImport, validateReceivingLineChange, validateReceivingStoreImport,
} from './validation';

function inventoryTargetId(): string | null {
  const { cfg, valid } = validateMssqlConfig('sklad');
  if (!valid) return null;
  const target = JSON.stringify([cfg.server, cfg.port, cfg.database, getInventoryTable()]);
  const hash = createHash('sha256').update(target).digest('hex').slice(0, 32);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
}

function sendReceiving(res: Response, payload: ReceivingPayload, status = 200) {
  return sendSuccess(res, receivingPayloadForRole(payload, res.locals.canViewReceivingCost === true), status);
}

export function createReceivingRouter() {
  const router = Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const store = (req as typeof req & { storeSession?: StoreSessionInfo }).storeSession;
    if (!store || req.get('X-Store-Id') !== String(store.storeId)) {
      return next(conflictError('当前门店已切换，请刷新进货单后重试'));
    }
    res.locals.receivingStoreId = store.storeId;
    const user = (req as typeof req & { userSession?: UserSessionInfo }).userSession?.user;
    res.locals.canViewReceivingCost = canViewCostAndMargin(user);
    return next();
  });

  router.get('/orders', asyncHandler(async (_req, res) => {
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendReceiving(res, await listReceivingOrders(pool));
  }));

  router.get('/orders/:id/categories', asyncHandler(async (req, res) => {
    const orderId = receivingId(req.params.id);
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    const { recordset } = await pool.request().input('orderId', sql.UniqueIdentifier, orderId).query<ReceivingCategoryLookupRow>(`
      SELECT i.Id AS lineId, i.ChineseName AS chineseName, i.Name AS name,
        c.code, c.name_zh AS nameZh, c.name_sk AS nameSk
      FROM dbo.ReceivingLine i
      LEFT JOIN dbo.product_meta m ON m.barcode = TRIM(i.Barcode) COLLATE Latin1_General_100_BIN2
      LEFT JOIN dbo.categories c ON c.code = m.category
      WHERE i.OrderId = @orderId;
    `);
    return sendSuccess(res, recordset.map(resolveReceivingCategory).filter(category => category !== null));
  }));

  router.get(['/orders/export/:format', '/orders/:id/export/:format'], asyncHandler(async (req, res) => {
    const format = req.params.format;
    if (format !== 'pos' && format !== 'audit') throw validationError('无效的货单导出格式');
    const id = req.params.id === undefined ? undefined : receivingId(req.params.id);
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    const orders = await listReceivingOrders(pool, id);
    if (id && !orders.length) throw notFoundError('该进货单已不存在，请刷新列表');
    const toXlsx = format === 'pos' ? exportToPosImportXlsx : exportToAuditResultXlsx;
    const workbook = toXlsx(orders.flatMap(order => order.items), res.locals.canViewReceivingCost === true);
    return res.attachment(`receiving-${format}.xlsx`).type(workbook.type).send(Buffer.from(await workbook.arrayBuffer()));
  }));

  router.post('/orders/import', asyncHandler(async (req, res) => {
    const input = validateReceivingImport(req.body);
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (input.mode === 'replace' && !canDeleteReceivingOrder(session?.user)) {
      throw forbiddenError('仅经理有权替换已有进货单');
    }
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendReceiving(res, await importReceivingOrder(pool, input), 201);
  }));

  router.get('/pending', asyncHandler(async (_req, res) => {
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendReceiving(res, await listPendingReceivingOrders(pool));
  }));

  router.post('/pending', asyncHandler(async (req, res) => {
    const input = validatePendingReceivingImport(req.body);
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (input.mode === 'replace' && !canDeleteReceivingOrder(session?.user)) {
      throw forbiddenError('仅经理有权替换已有进货单');
    }
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendReceiving(res, await stageReceivingOrder(pool, input), 201);
  }));

  router.post('/pending/:id/confirm', asyncHandler(async (req, res) => {
    const id = receivingId(req.params.id);
    const input = validatePendingReceivingConfirmation(req.body);
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    const confirmed = await confirmPendingReceivingOrder(pool, id, input,
      canDeleteReceivingOrder(session?.user), lookupReceivingPrices);
    return sendReceiving(res, confirmed);
  }));

  router.delete('/pending/:id', asyncHandler(async (req, res) => {
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (!canDeleteReceivingOrder(session?.user)) throw forbiddenError('仅经理有权删除待确认货单');
    const id = receivingId(req.params.id);
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    await deletePendingReceivingOrder(pool, id);
    return sendSuccess(res, null);
  }));

  router.patch('/orders/:id/direct-import', asyncHandler(async (req, res) => {
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (!hasPermission(session?.user, 'inventory')) throw forbiddenError('账户需要库存管理权限才能设置直接入库');
    const orderId = receivingId(req.params.id);
    const version = receivingVersion(req.body?.version);
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') throw validationError('无效的直接入库设置');
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendReceiving(res, await setReceivingOrderDirectImport(pool, orderId, version, enabled));
  }));

  router.delete('/orders/:id', asyncHandler(async (req, res) => {
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (!canDeleteReceivingOrder(session?.user)) {
      throw forbiddenError('仅经理有权删除进货单');
    }
    const orderId = receivingId(req.params.id);
    const version = receivingVersion(req.body?.version);
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    await deleteReceivingOrder(pool, orderId, version);
    return sendSuccess(res, null);
  }));

  router.patch('/lines/:id', asyncHandler(async (req, res) => {
    const id = receivingId(req.params.id);
    const input = validateReceivingLineChange(req.body);
    if ('changes' in input && input.changes.unitPrice2 !== undefined && !res.locals.canViewReceivingCost) {
      throw forbiddenError('账户无权修改采购成本');
    }
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendReceiving(res, await changeReceivingLine(pool, id, input));
  }));

  function trackStoreWrite(
    pool: Awaited<ReturnType<typeof getHostedStorePool>>, itemId: string,
    input: Parameters<typeof recordReceivingStoreFailure>[2],
  ) {
    let storeError: AppError | undefined;
    return {
      async run<T>(write: () => Promise<T>) {
        try {
          return await write();
        } catch (error) {
          if (error instanceof AppError) storeError = error;
          throw error;
        }
      },
      async report(error: unknown) {
        const cause = storeError ?? (error instanceof AppError ? error : undefined);
        if (cause) await recordReceivingStoreFailure(pool, itemId, input, cause.message).catch(() => undefined);
        throw error;
      },
    };
  }

  router.post('/lines/:id/arrival', asyncHandler(async (req, res) => {
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (!hasPermission(session?.user, 'inventory')) throw forbiddenError('账户需要库存管理权限才能入库');
    const itemId = receivingId(req.params.id);
    const input = validateReceivingArrival(req.body);
    const storeId: number = res.locals.receivingStoreId;
    const pool = await getHostedStorePool(storeId);
    const attempt = trackStoreWrite(pool, itemId, input);
    return sendReceiving(res, await commitReceivingArrival(
      pool, itemId, input, inventoryTargetId(),
      application => attempt.run(() => applyReceivingStoreApplication(application, storeId)),
      application => attempt.run(() => preflightReceivingStoreApplication(application, storeId)),
    ).catch(attempt.report));
  }));

  router.post('/lines/:id/store-import', asyncHandler(async (req, res) => {
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (!hasPermission(session?.user, 'inventory')) throw forbiddenError('账户需要库存管理权限才能入库');
    const itemId = receivingId(req.params.id);
    const input = validateReceivingStoreImport(req.body);
    const storeId: number = res.locals.receivingStoreId;
    const targetId = inventoryTargetId();
    const pool = await getHostedStorePool(storeId);
    const attempt = trackStoreWrite(pool, itemId, input);
    return sendReceiving(res, await commitReceivingLineToStore(
      pool, itemId, input.version, input.newPrice, targetId,
      (line, price) => attempt.run(() => importReceivingLineToStore(line, price, storeId)),
      (line, price) => attempt.run(() => preflightReceivingStoreImport(line, price, storeId))
    ).catch(attempt.report));
  }));

  router.use(((err, _req, _res, next) => {
    if (err instanceof AppError) return next(err);
    console.error('Receiving database operation failed:', err?.code ?? 'UNKNOWN', err?.number ?? '');
    return next(serverError('暂时无法访问进货单数据库，请稍后重试'));
  }) as import('express').ErrorRequestHandler);

  return router;
}
