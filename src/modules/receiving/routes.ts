import { Router } from 'express';
import { canDeleteReceivingOrder } from '../../core/auth/permissions';
import { getHostedStorePool } from '../../core/db/hostedSql';
import { AppError, asyncHandler, conflictError, forbiddenError, sendSuccess, serverError } from '../../core/http/envelope';
import type { StoreSessionInfo, UserSessionInfo } from '../../core/db/metaStore';
import { changeReceivingLine, deleteReceivingOrder, importReceivingOrder, listReceivingOrders } from './repository';
import { receivingId, receivingVersion, validateReceivingImport, validateReceivingLineChange } from './validation';

export function createReceivingRouter() {
  const router = Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const store = (req as typeof req & { storeSession?: StoreSessionInfo }).storeSession;
    if (!store || req.get('X-Store-Id') !== String(store.storeId)) {
      return next(conflictError('当前门店已切换，请刷新进货单后重试'));
    }
    res.locals.receivingStoreId = store.storeId;
    return next();
  });

  router.get('/orders', asyncHandler(async (_req, res) => {
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendSuccess(res, await listReceivingOrders(pool));
  }));

  router.post('/orders/import', asyncHandler(async (req, res) => {
    const input = validateReceivingImport(req.body);
    const session = (req as typeof req & { userSession?: UserSessionInfo }).userSession;
    if (input.mode === 'replace' && !canDeleteReceivingOrder(session?.user)) {
      throw forbiddenError('仅经理有权替换已有进货单');
    }
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendSuccess(res, await importReceivingOrder(pool, input), 201);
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
    const pool = await getHostedStorePool(res.locals.receivingStoreId);
    return sendSuccess(res, await changeReceivingLine(pool, id, input));
  }));

  router.use(((err, _req, _res, next) => {
    if (err instanceof AppError) return next(err);
    console.error('Receiving database operation failed:', err?.code ?? 'UNKNOWN', err?.number ?? '');
    return next(serverError('暂时无法访问进货单数据库，请稍后重试'));
  }) as import('express').ErrorRequestHandler);

  return router;
}
