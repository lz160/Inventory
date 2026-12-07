import sql from 'mssql';
import { canEditPostedReceivingField } from './lineFields';
import type { StoreImportApplication } from './storeImport';
import {
  AppError,
  conflictError,
  forbiddenError,
  notFoundError,
  serverError,
  validationError,
} from '../../core/http/envelope';
import type {
  ChangeReceivingLine,
  ConfirmPendingReceivingOrder,
  ImportReceivingOrder,
  ImportedLine,
  PendingImportedLine,
  PendingImportReceivingOrder,
  PendingReceivingOrder,
  ReceivingChanges,
  ReceivingLine,
  ReceivingLineResult,
  ReceivingOrder,
  ReceivingPriceQuote,
} from './types';

const stockImport = 'stock-import';
const stockQtyIntent = 'stock-qty';
const stockPriceIntent = 'stock-price';
const stockImportTypes = `N'${stockImport}', N'${stockQtyIntent}', N'${stockPriceIntent}'`;
const isLegacyStoreImport = `op.OperationType = N'${stockImport}' AND op.TargetId = i.Id`;
const postedStockQuantity = `COALESCE(arrival.PostedStockQty,
  CASE WHEN ${isLegacyStoreImport} AND i.ReceivedQty > i.DamagedQty THEN i.ReceivedQty - i.DamagedQty ELSE 0 END)`;

const lineColumns = `
  i.Id AS id, i.OrderId AS orderId, i.Sequence AS seq, i.Name AS name, i.ChineseName AS chineseName,
  i.UnitPrice AS unitPrice, i.DiscountPrice AS discountPrice, i.Barcode AS barcode,
  i.PreviousStorePrice AS previousStorePrice,
  i.ExpectedQty AS expectedQty, i.ItemNo AS itemNo, i.UnitPrice2 AS unitPrice2, i.Supplier AS supplier,
  i.ReceivedQty AS receivedQty, i.DamagedQty AS damagedQty, i.ActualBilledPrice AS actualBilledPrice,
  i.Notes AS notes, i.LastScannedAt AS lastScannedAt, i.Version AS version,
  o.DirectStoreImport AS directStoreImport, i.StoreImportBaselineQty AS storeImportBaselineQty,
  CAST(CASE WHEN (${isLegacyStoreImport}) OR arrival.PostedStockQty > 0
    THEN 1 ELSE 0 END AS bit) AS storeImported,
  CASE op.OperationType
    WHEN N'${stockQtyIntent}' THEN 'keep'
    WHEN N'${stockPriceIntent}' THEN 'adjust'
  END AS storeImportPending,
  CASE
    WHEN op.OperationType = N'${stockPriceIntent}' THEN COALESCE(op.StoreImportPrice, i.UnitPrice)
    ELSE COALESCE(arrival.LastStorePrice, CASE WHEN ${isLegacyStoreImport} THEN op.StoreImportPrice END)
  END AS storeImportPrice,
  CAST(CASE WHEN arrival.OperationId IS NULL THEN 0 ELSE 1 END AS bit) AS arrivalConfirmed,
  ${postedStockQuantity} AS postedStockQty,
  arrival.StoreTargetId AS receiptStoreTargetId,
  lastWrite.FinalizedAt AS storeLastImportedAt,
  failure.Reason AS storeFailureReason, failure.FailedAt AS storeFailedAt,
  failure.OperationId AS storeFailedOperationId, failure.MissingQty AS storeFailedMissingQty, failure.NewPrice AS storeFailedPrice,
  pendingReceipt.OperationId AS receiptPendingId,
  pendingReceipt.MissingQty AS receiptPendingMissingQty,
  pendingReceipt.NewPrice AS receiptPendingNewPrice
`;

const lineStockJoins = `
  LEFT JOIN dbo.ReceivingOperation op ON op.Id = i.Id
  LEFT JOIN dbo.ReceivingStoreFailure failure ON failure.LineId = i.Id AND failure.LineVersion = i.Version
  LEFT JOIN dbo.ReceivingArrival pendingReceipt ON pendingReceipt.LineId = i.Id AND pendingReceipt.FinalizedAt IS NULL
  OUTER APPLY (
    SELECT TOP (1) r.OperationId, r.PostedStockQty, r.StoreTargetId, r.LastStorePrice, r.FinalizedAt
    FROM dbo.ReceivingArrival r WHERE r.LineId = i.Id AND r.FinalizedAt IS NOT NULL
    ORDER BY r.ArrivalNumber DESC
  ) arrival
  OUTER APPLY (
    SELECT TOP (1) r.FinalizedAt FROM dbo.ReceivingArrival r
    WHERE r.LineId = i.Id AND r.FinalizedAt IS NOT NULL AND r.StockDelta > 0
    ORDER BY r.ArrivalNumber DESC
  ) lastWrite
`;

type LineRow = Omit<ReceivingLine, 'lastScannedAt' | 'storeImportPending' | 'storeLastImportedAt'> & {
  lastScannedAt: Date | null;
  storeImportPending: 'keep' | 'adjust' | null;
  storeImportPrice: number | null;
  directStoreImport: boolean;
  storeImportBaselineQty: number;
  arrivalConfirmed: boolean;
  postedStockQty: number;
  receiptStoreTargetId: string | null;
  storeLastImportedAt: Date | null;
  storeFailureReason: string | null;
  storeFailedAt: Date | null;
  storeFailedOperationId: string | null;
  storeFailedMissingQty: number | null;
  storeFailedPrice: number | null;
  receiptPendingId: string | null;
  receiptPendingMissingQty: number | null;
  receiptPendingNewPrice: number | null;
};
type OrderRow = LineRow & {
  headerId: string;
  title: string;
  createdAt: Date;
  completedAt: Date | null;
  headerVersion: number;
};

function toLine(row: LineRow): ReceivingLine {
  return {
    id: row.id.toLowerCase(),
    orderId: row.orderId?.toLowerCase(),
    seq: row.seq,
    name: row.name,
    chineseName: row.chineseName,
    unitPrice: row.unitPrice,
    previousStorePrice: row.previousStorePrice,
    discountPrice: row.discountPrice,
    barcode: row.barcode,
    expectedQty: row.expectedQty,
    itemNo: row.itemNo,
    unitPrice2: row.unitPrice2,
    supplier: row.supplier,
    receivedQty: row.receivedQty,
    damagedQty: row.damagedQty,
    actualBilledPrice: row.actualBilledPrice,
    notes: row.notes,
    lastScannedAt: row.lastScannedAt?.toISOString(),
    directStoreImport: row.directStoreImport,
    storeImportBaselineQty: row.storeImportBaselineQty,
    storeImported: Boolean(row.storeImported),
    storeImportPending: row.storeImportPending ?? undefined,
    storeImportPrice: row.storeImportPrice,
    arrivalConfirmed: row.arrivalConfirmed,
    postedStockQty: row.postedStockQty,
    storeReceiptPending: row.receiptPendingId ? {
      operationId: row.receiptPendingId.toLowerCase(),
      missingQty: row.receiptPendingMissingQty!,
      newPrice: row.receiptPendingNewPrice,
    } : undefined,
    storeLastImportedAt: row.postedStockQty > 0 ? row.storeLastImportedAt?.toISOString() : undefined,
    storeFailure: row.storeFailureReason && row.storeFailedAt ? {
      reason: row.storeFailureReason, failedAt: row.storeFailedAt.toISOString(),
      operationId: row.storeFailedOperationId?.toLowerCase(), missingQty: row.storeFailedMissingQty ?? undefined,
      newPrice: row.storeFailedPrice,
    } : undefined,
    version: row.version,
  };
}

async function inReceivingTransaction<T>(
  pool: sql.ConnectionPool,
  lock: 'Shared' | 'Exclusive',
  work: (transaction: sql.Transaction) => Promise<T>
): Promise<T> {
  const tx = new sql.Transaction(pool);
  await tx.begin();

  try {
    const result = await tx.request().input('lock', sql.VarChar(9), lock).query<{ lockResult: number }>(`
      DECLARE @result int;
      EXEC @result = sp_getapplock
        @Resource = N'WorkbenchReceiving', @LockMode = @lock, @LockOwner = N'Transaction',
        @LockTimeout = 10000;
      SELECT @result AS lockResult;
    `);
    if (result.recordset[0].lockResult < 0) {
      throw serverError('验货数据正在保存，请稍后重试');
    }
    const data = await work(tx);
    await tx.commit();
    return data;
  } catch (err) {
    await tx.rollback().catch(() => undefined);
    throw err;
  }
}

async function getRecordedOperation(tx: sql.Transaction, operationId: string) {
  const result = await tx.request().input('operationId', sql.UniqueIdentifier, operationId)
    .query<{ operationType: string; targetId: string }>(`
      SELECT OperationType AS operationType, TargetId AS targetId
      FROM dbo.ReceivingOperation WHERE Id = @operationId;
    `);
  return result.recordset[0];
}

async function isRecorded(
  tx: sql.Transaction, operationId: string, operationType: string, targetId: string
): Promise<boolean> {
  const recorded = await getRecordedOperation(tx, operationId);
  if (!recorded) return false;
  if (recorded.operationType !== operationType || recorded.targetId.toLowerCase() !== targetId) {
    throw conflictError('操作编号已用于另一项修改');
  }
  return true;
}

async function recordOperation(
  tx: sql.Transaction, operationId: string, operationType: string, targetId: string, storeImportPrice: number | null = null
) {
  await tx.request()
    .input('operationId', sql.UniqueIdentifier, operationId)
    .input('operationType', sql.VarChar(12), operationType)
    .input('targetId', sql.UniqueIdentifier, targetId)
    .input('storeImportPrice', sql.Decimal(18, 6), storeImportPrice)
    .query(`
      INSERT dbo.ReceivingOperation (Id, OperationType, TargetId, StoreImportPrice)
      VALUES (@operationId, @operationType, @targetId, @storeImportPrice);
    `);
}

async function selectOrders(tx: sql.Transaction, orderId?: string): Promise<ReceivingOrder[]> {
  const result = await tx.request().input('orderId', sql.UniqueIdentifier, orderId ?? null)
    .query<OrderRow>(`
      SELECT o.Id AS headerId, o.Title AS title, o.CreatedAt AS createdAt, o.CompletedAt AS completedAt,
        o.Version AS headerVersion, ${lineColumns}
      FROM dbo.ReceivingOrder o
      LEFT JOIN dbo.ReceivingLine i ON i.OrderId = o.Id
      ${lineStockJoins}
      WHERE @orderId IS NULL OR o.Id = @orderId
      ORDER BY o.OrderNumber, i.LineNumber;
    `);

  const orders = new Map<string, ReceivingOrder>();
  for (const row of result.recordset) {
    let order = orders.get(row.headerId);
    if (!order) {
      order = {
        id: row.headerId.toLowerCase(),
        title: row.title,
        createdAt: row.createdAt.toISOString().slice(0, 10),
        completedAt: row.completedAt?.toISOString(),
        isActive: true,
        version: row.headerVersion,
        directStoreImport: row.directStoreImport,
        items: [],
      };
      orders.set(row.headerId, order);
    }
    if (row.id) order.items.push(toLine(row));
  }
  return Array.from(orders.values());
}

async function getOrderVersion(tx: sql.Transaction, orderId: string): Promise<number> {
  const result = await tx.request().input('orderId', sql.UniqueIdentifier, orderId)
    .query<{ version: number }>('SELECT Version AS version FROM dbo.ReceivingOrder WHERE Id = @orderId');
  const order = result.recordset[0];
  if (!order) throw notFoundError('该进货单已不存在，请刷新列表');
  return order.version;
}

async function requireOrderMayBeRemoved(tx: sql.Transaction, orderId: string) {
  const result = await tx.request().input('orderId', sql.UniqueIdentifier, orderId).query(`
    SELECT TOP (1) i.Id
    FROM dbo.ReceivingLine i
    WHERE i.OrderId = @orderId AND (
      EXISTS (SELECT 1 FROM dbo.ReceivingOperation op WHERE op.Id = i.Id AND op.OperationType IN (${stockImportTypes}))
      OR EXISTS (SELECT 1 FROM dbo.ReceivingArrival r WHERE r.LineId = i.Id AND r.StockDelta > 0)
    );
  `);
  if (result.recordset.length) throw conflictError('该货单包含已入库或正在入库的商品，无法删除或替换');
}

async function updateOrderCompletion(tx: sql.Transaction, orderId: string) {
  await tx.request().input('orderId', sql.UniqueIdentifier, orderId).query(`
    UPDATE dbo.ReceivingOrder SET
      Version = Version + 1,
      CompletedAt = CASE
        WHEN EXISTS (SELECT 1 FROM dbo.ReceivingLine WHERE OrderId = @orderId)
          AND NOT EXISTS (
            SELECT 1 FROM dbo.ReceivingLine WHERE OrderId = @orderId AND ReceivedQty < ExpectedQty
          )
          THEN COALESCE(CompletedAt, SYSUTCDATETIME())
        ELSE NULL
      END
    WHERE Id = @orderId;
  `);
}

export function listReceivingOrders(pool: sql.ConnectionPool, orderId?: string): Promise<ReceivingOrder[]> {
  return inReceivingTransaction(pool, 'Shared', (tx) => selectOrders(tx, orderId));
}

type StoredLine = ImportedLine & { previousStorePrice?: number };

async function applyReceivingImport(
  tx: sql.Transaction, orderId: string, input: Omit<ImportReceivingOrder, 'items'> & { items: StoredLine[] }
) {
  const { mode, title, items } = input;
  const orderRequest = tx.request()
    .input('orderId', sql.UniqueIdentifier, orderId)
    .input('title', sql.NVarChar(255), title);
  if (mode === 'new_order') {
    await orderRequest.query('INSERT dbo.ReceivingOrder (Id, Title) VALUES (@orderId, @title);');
  } else {
    const version = await getOrderVersion(tx, orderId);
    if (mode === 'replace') {
      if (version !== input.version) throw conflictError('进货单已被更新，请确认最新内容后再替换');
      await requireOrderMayBeRemoved(tx, orderId);
      await orderRequest.query(`
        DELETE dbo.ReceivingLine WHERE OrderId = @orderId;
        UPDATE dbo.ReceivingOrder SET Title = @title, CompletedAt = NULL WHERE Id = @orderId;
      `);
    }
  }

  await tx.request()
    .input('orderId', sql.UniqueIdentifier, orderId)
    .input('items', sql.NVarChar(sql.MAX), JSON.stringify(items))
    .input('append', sql.Bit, mode === 'append')
    .query(`
      DECLARE @baseSequence int = ISNULL(
        (SELECT MAX(Sequence) FROM dbo.ReceivingLine WHERE OrderId = @orderId), 0
      );
      INSERT dbo.ReceivingLine (
        Id, OrderId, Sequence, Name, ChineseName, UnitPrice, DiscountPrice, Barcode,
        ExpectedQty, ItemNo, UnitPrice2, Supplier, ReceivedQty, DamagedQty, ActualBilledPrice, Notes,
        PreviousStorePrice
      )
      SELECT NEWID(), @orderId,
        CASE WHEN @append = 1 THEN @baseSequence + CONVERT(int, j.[key]) + 1 ELSE i.seq END,
        i.name, i.chineseName, i.unitPrice, i.discountPrice, i.barcode,
        i.expectedQty, i.itemNo, i.unitPrice2, i.supplier, 0, 0, i.actualBilledPrice, N'', i.previousStorePrice
      FROM OPENJSON(@items) j
      CROSS APPLY OPENJSON(j.value) WITH (
        seq int, name nvarchar(500), chineseName nvarchar(500), unitPrice decimal(18,6),
        discountPrice decimal(18,6), barcode nvarchar(100), expectedQty decimal(18,6),
        itemNo nvarchar(200), unitPrice2 decimal(18,6), supplier nvarchar(255),
        actualBilledPrice decimal(18,6), previousStorePrice decimal(18,6)
      ) i
      ORDER BY CONVERT(int, j.[key]);
    `);
  await updateOrderCompletion(tx, orderId);
}

async function requireOrder(tx: sql.Transaction, orderId: string): Promise<ReceivingOrder> {
  const [order] = await selectOrders(tx, orderId);
  if (!order) throw notFoundError('该进货单已不存在，请刷新列表');
  return order;
}

export function setReceivingOrderDirectImport(
  pool: sql.ConnectionPool, orderId: string, version: number, enabled: boolean
): Promise<ReceivingOrder> {
  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    const { recordset: [order] } = await tx.request().input('orderId', sql.UniqueIdentifier, orderId)
      .query<{ directStoreImport: boolean; version: number }>(`
        SELECT DirectStoreImport AS directStoreImport, Version AS version
        FROM dbo.ReceivingOrder WHERE Id = @orderId;
      `);
    if (!order) throw notFoundError('该进货单已不存在，请刷新列表');
    if (order.directStoreImport === enabled) return requireOrder(tx, orderId);
    if (order.version !== version) throw conflictError('进货单已被更新，请刷新后再修改入库设置');

    const { recordset: pending } = await tx.request().input('orderId', sql.UniqueIdentifier, orderId).query(`
      SELECT TOP (1) i.Id FROM dbo.ReceivingLine i
      WHERE i.OrderId = @orderId AND (
        EXISTS (SELECT 1 FROM dbo.ReceivingOperation op WHERE op.Id = i.Id
          AND op.OperationType IN (N'${stockQtyIntent}', N'${stockPriceIntent}'))
        OR EXISTS (SELECT 1 FROM dbo.ReceivingArrival r WHERE r.LineId = i.Id AND r.FinalizedAt IS NULL)
      );
    `);
    if (pending.length) throw conflictError('货单还有待确认的入库操作，请先处理后再修改入库设置');

    await tx.request()
      .input('orderId', sql.UniqueIdentifier, orderId)
      .input('enabled', sql.Bit, enabled)
      .query(`
        UPDATE i SET Version = i.Version + 1,
          StoreImportBaselineQty = CASE
            WHEN @enabled = 0 THEN i.StoreImportBaselineQty
            WHEN counts.unpostedQty > 0 THEN counts.unpostedQty
            ELSE 0
          END
        FROM dbo.ReceivingLine i
        ${lineStockJoins}
        CROSS APPLY (SELECT i.ReceivedQty - i.DamagedQty - ${postedStockQuantity} AS unpostedQty) counts
        WHERE i.OrderId = @orderId;

        UPDATE dbo.ReceivingOrder SET DirectStoreImport = @enabled, Version = Version + 1
        WHERE Id = @orderId;
      `);
    return requireOrder(tx, orderId);
  });
}

export function importReceivingOrder(
  pool: sql.ConnectionPool, input: ImportReceivingOrder
): Promise<ReceivingOrder> {
  const { operationId, mode } = input;
  const orderId = input.orderId ?? operationId;

  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    if (!(await isRecorded(tx, operationId, mode, orderId))) {
      await applyReceivingImport(tx, orderId, input);
      await recordOperation(tx, operationId, mode, orderId);
    }
    return requireOrder(tx, orderId);
  });
}

type PendingRow = {
  id: string;
  createdAt: Date;
  payload: string | null;
  confirmedOrderId: string | null;
};

function toPending(row: PendingRow, input: PendingImportReceivingOrder): PendingReceivingOrder {
  const id = row.id.toLowerCase();
  return {
    id,
    title: input.title,
    mode: input.mode,
    orderId: input.orderId,
    createdAt: row.createdAt.toISOString(),
    items: input.items.map((item, index) => ({
      ...item, id: `${id}:${index}`, receivedQty: 0, damagedQty: 0, notes: '',
    })),
  };
}

const pendingColumns = 'Id AS id, CreatedAt AS createdAt, Payload AS payload, ConfirmedOrderId AS confirmedOrderId';

async function getPending(tx: sql.Transaction, id: string): Promise<PendingRow> {
  const { recordset } = await tx.request().input('id', sql.UniqueIdentifier, id)
    .query<PendingRow>(`SELECT ${pendingColumns} FROM dbo.ReceivingPending WHERE Id = @id;`);
  if (!recordset.length) throw notFoundError('该待确认货单已不存在，请刷新列表');
  return recordset[0];
}

function readPendingPayload(row: PendingRow): PendingImportReceivingOrder {
  if (row.payload === null) throw conflictError('该货单已确认，请刷新列表');
  return JSON.parse(row.payload) as PendingImportReceivingOrder;
}

export function listPendingReceivingOrders(pool: sql.ConnectionPool): Promise<PendingReceivingOrder[]> {
  return inReceivingTransaction(pool, 'Shared', async (tx) => {
    const { recordset } = await tx.request().query<PendingRow>(`
      SELECT ${pendingColumns} FROM dbo.ReceivingPending WHERE ConfirmedOrderId IS NULL
      ORDER BY CreatedAt DESC, Id DESC;
    `);
    return recordset.map((row) => toPending(row, readPendingPayload(row)));
  });
}

export function stageReceivingOrder(
  pool: sql.ConnectionPool, input: PendingImportReceivingOrder
): Promise<PendingReceivingOrder> {
  const { operationId: id, orderId, mode } = input;
  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    if (!(await isRecorded(tx, id, 'stage', id))) {
      if (mode !== 'new_order') {
        const version = await getOrderVersion(tx, orderId!);
        if (mode === 'replace') {
          if (input.version !== version) throw conflictError('进货单已被更新，请确认最新内容后再替换');
          await requireOrderMayBeRemoved(tx, orderId!);
        }
      }
      await tx.request().input('id', sql.UniqueIdentifier, id)
        .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(input))
        .query('INSERT dbo.ReceivingPending (Id, Payload) VALUES (@id, @payload);');
      await recordOperation(tx, id, 'stage', id);
    }
    const row = await getPending(tx, id);
    return toPending(row, readPendingPayload(row));
  });
}

type StorePriceLookup = (barcodes: string[]) => Promise<Map<string, ReceivingPriceQuote>>;

async function resolvePendingPrices(
  items: PendingImportedLine[], confirmation: ConfirmPendingReceivingOrder, lookup: StorePriceLookup
): Promise<StoredLine[]> {
  const selected = new Map<number, number>();
  const previous = new Map<number, number>();
  const quotes = [];
  for (const { line, price } of confirmation.storePrices) {
    const barcode = items[line]?.barcode;
    if (!barcode || !/^\d{1,13}$/.test(barcode)) throw validationError('选中的商品行没有有效条码');
    selected.set(line, price);
    quotes.push({ barcode, price });
  }
  for (const { line, price } of confirmation.filePrices ?? []) {
    const item = items[line];
    if (!item || !/^\d{1,13}$/.test(item.barcode)) throw validationError('选中的商品行没有有效条码');
    if (item.unitPrice === null || Math.round(item.unitPrice * 100) === Math.round(price * 100)) {
      throw validationError('只有与门店价不同的货单价可以保留原门店价');
    }
    previous.set(line, price);
    quotes.push({ barcode: item.barcode, price });
  }
  for (const { line, price } of confirmation.manualPrices ?? []) {
    if (items[line]?.unitPrice !== null) throw validationError('只能为缺少货单价的商品手填售价');
    selected.set(line, price);
  }
  const resolved = items.map((item, line): StoredLine => {
    const unitPrice = selected.get(line) ?? item.unitPrice;
    if (unitPrice === null) throw validationError(`第 ${line + 1} 项商品缺少单价，请选用门店价或手填售价`);
    const actualBilledPrice = item.unitPrice === null && item.discountPrice <= 0 ? unitPrice : item.actualBilledPrice;
    return { ...item, unitPrice, actualBilledPrice, previousStorePrice: previous.get(line) };
  });
  if (quotes.length) {
    const latest = await lookup(quotes.map(({ barcode }) => barcode));
    if (quotes.some(({ barcode, price }) => latest.get(barcode)?.price !== price)) {
      throw conflictError('门店售价已变动或无法匹配，请重新打开比价确认');
    }
  }
  return resolved;
}

export async function confirmPendingReceivingOrder(
  pool: sql.ConnectionPool, id: string, confirmation: ConfirmPendingReceivingOrder,
  canReplace: boolean, lookup: StorePriceLookup
): Promise<ReceivingOrder> {
  const { operationId, storePrices, filePrices } = confirmation;
  async function getConfirmation(tx: sql.Transaction, row: PendingRow) {
    if (await isRecorded(tx, operationId, 'confirm', id)) {
      return row.confirmedOrderId!.toLowerCase();
    }
    return null;
  }
  function getAuthorizedImport(row: PendingRow) {
    const input = readPendingPayload(row);
    if (input.mode === 'replace' && !canReplace) throw forbiddenError('仅经理有权替换已有进货单');
    return input;
  }

  let pricedItems: StoredLine[] | undefined;
  if (storePrices.length || filePrices?.length) {
    // The pending rows are immutable, so the remote lookup does not need to hold the SQL write lock.
    const pending = await inReceivingTransaction(pool, 'Shared', async (tx) => {
      const row = await getPending(tx, id);
      const orderId = await getConfirmation(tx, row);
      if (orderId) return { order: await requireOrder(tx, orderId) };
      return { input: getAuthorizedImport(row) };
    });
    if (pending.order) return pending.order;
    pricedItems = await resolvePendingPrices(pending.input!.items, confirmation, lookup);
  }

  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    const row = await getPending(tx, id);
    const confirmedId = await getConfirmation(tx, row);
    if (confirmedId) return requireOrder(tx, confirmedId);
    const input = getAuthorizedImport(row);
    const orderId = input.orderId ?? id;
    const items = pricedItems ?? await resolvePendingPrices(input.items, confirmation, lookup);
    await applyReceivingImport(tx, orderId, { ...input, items });
    await tx.request().input('id', sql.UniqueIdentifier, id)
      .input('orderId', sql.UniqueIdentifier, orderId)
      .query('UPDATE dbo.ReceivingPending SET Payload = NULL, ConfirmedOrderId = @orderId WHERE Id = @id;');
    await recordOperation(tx, operationId, 'confirm', id);
    return requireOrder(tx, orderId);
  });
}

export function deletePendingReceivingOrder(pool: sql.ConnectionPool, id: string): Promise<void> {
  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    await tx.request().input('id', sql.UniqueIdentifier, id)
      .query('DELETE dbo.ReceivingPending WHERE Id = @id AND ConfirmedOrderId IS NULL;');
  });
}

export function deleteReceivingOrder(
  pool: sql.ConnectionPool, orderId: string, expectedVersion: number
): Promise<void> {
  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    await requireOrderMayBeRemoved(tx, orderId);
    const result = await tx.request()
      .input('orderId', sql.UniqueIdentifier, orderId)
      .input('version', sql.Int, expectedVersion)
      .query(`
        DELETE dbo.ReceivingOrder WHERE Id = @orderId AND Version = @version;
        SELECT Id FROM dbo.ReceivingOrder WHERE Id = @orderId;
      `);
    if (result.recordset.length) throw conflictError('进货单已被更新，请确认最新内容后再删除');
  });
}

async function readLine(tx: sql.Transaction, itemId: string) {
  const result = await tx.request().input('itemId', sql.UniqueIdentifier, itemId)
    .query<LineRow & { headerVersion: number; completedAt: Date | null }>(`
      SELECT ${lineColumns}, o.Version AS headerVersion, o.CompletedAt AS completedAt
      FROM dbo.ReceivingLine i JOIN dbo.ReceivingOrder o ON o.Id = i.OrderId
      ${lineStockJoins}
      WHERE i.Id = @itemId;
    `);
  const row = result.recordset[0];
  if (!row) throw notFoundError('该验货明细已不存在，请刷新列表');
  return row;
}

export async function recordReceivingStoreFailure(
  pool: sql.ConnectionPool, itemId: string,
  input: { version: number; newPrice: number | null; operationId?: string; missingQty?: number },
  reason: string,
) {
  await inReceivingTransaction(pool, 'Exclusive', async tx => {
    const row = await readLine(tx, itemId);
    // A successful write or an edit on another device makes this failure stale.
    if (row.receiptPendingId && row.receiptPendingId.toLowerCase() !== input.operationId) return;
    if (row.version !== input.version && !(input.operationId ? row.receiptPendingId?.toLowerCase() === input.operationId : row.storeImportPending)) return;
    await tx.request()
      .input('id', sql.UniqueIdentifier, itemId).input('version', sql.Int, row.version)
      .input('operation', sql.UniqueIdentifier, input.operationId ?? null)
      .input('missing', sql.Decimal(18, 6), input.missingQty ?? null)
      .input('price', sql.Decimal(18, 6), input.newPrice)
      .input('reason', sql.NVarChar(500), reason.slice(0, 500))
      .query(`
        UPDATE dbo.ReceivingStoreFailure WITH (UPDLOCK, SERIALIZABLE)
          SET LineVersion=@version, OperationId=@operation, MissingQty=@missing, NewPrice=@price, Reason=@reason,
              FailedAt=SYSUTCDATETIME() WHERE LineId=@id;
        IF @@ROWCOUNT = 0
          INSERT dbo.ReceivingStoreFailure (LineId,LineVersion,OperationId,MissingQty,NewPrice,Reason)
            VALUES (@id,@version,@operation,@missing,@price,@reason);
      `);
  });
}

function toLineResult(row: Awaited<ReturnType<typeof readLine>>): ReceivingLineResult {
  return {
    item: toLine(row),
    orderId: row.orderId!.toLowerCase(),
    version: row.headerVersion,
    completedAt: row.completedAt?.toISOString(),
  };
}

export async function commitReceivingLineToStore(
  pool: sql.ConnectionPool, itemId: string, version: number, newPrice: number | null, storeTarget: string | null,
  importToStore: (line: ReceivingLine, newPrice: number | null) => Promise<unknown>,
  preflightStore: (line: ReceivingLine, newPrice: number | null) => Promise<void>
): Promise<ReceivingLineResult> {
  const intentType = newPrice === null ? stockQtyIntent : stockPriceIntent;

  function requireConfirmedVersion(row: Awaited<ReturnType<typeof readLine>>) {
    if (row.version !== version) throw conflictError('该商品已被更新，请刷新后再入库');
    if (!row.lastScannedAt) throw validationError('请先确认该商品的实收数量，再入库');
  }

  function requireMatchingIntent(operation: Awaited<ReturnType<typeof getRecordedOperation>>, row: LineRow) {
    if (operation.operationType !== intentType || row.storeImportPrice !== newPrice) {
      throw conflictError('该商品的上次入库仍待确认，请刷新后按原先提交的售价重试');
    }
    if (operation.targetId.toLowerCase() !== storeTarget) {
      throw conflictError('门店库存数据库配置已变更，请联系管理员恢复原配置后重试入库');
    }
  }

  // Persist the intent before contacting the store. A lost commit response must leave the line protected.
  const saved = await inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    const row = await readLine(tx, itemId);
    if (row.storeImported) return toLineResult(row);
    if (row.arrivalConfirmed || row.receiptPendingId) throw conflictError('该商品已有到货确认，请在到货核对中继续处理');
    requireConfirmedVersion(row);
    if (!storeTarget) throw validationError('门店库存数据库尚未配置或配置无效，请联系管理员');
    const operation = await getRecordedOperation(tx, itemId);
    if (operation) {
      if (!row.storeImportPending) throw conflictError('操作编号已用于另一项修改');
      requireMatchingIntent(operation, row);
    } else {
      if (!row.directStoreImport || row.storeImportBaselineQty > 0) {
        throw conflictError('该商品不能补录已核对的库存，请在到货核对中继续处理');
      }
      await preflightStore(toLine(row), newPrice);
      await recordOperation(tx, itemId, intentType, storeTarget, newPrice);
    }
  });
  if (saved) return saved;

  const result = await inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    const row = await readLine(tx, itemId);
    if (row.storeImported) return toLineResult(row);
    if (row.arrivalConfirmed || row.receiptPendingId) throw conflictError('该商品已有到货确认，请在到货核对中继续处理');
    requireConfirmedVersion(row);
    const operation = await getRecordedOperation(tx, itemId);
    if (!operation) throw conflictError('入库申请已变更，请刷新后重试');
    requireMatchingIntent(operation, row);

    try {
      await importToStore(toLine(row), newPrice);
    } catch (error) {
      // The store service raises these only when its journal and stock writes have not committed.
      if (!(error instanceof AppError) || ![403, 404, 409, 422].includes(error.httpStatus)) throw error;
      await tx.request().input('itemId', sql.UniqueIdentifier, itemId)
        .query('DELETE dbo.ReceivingOperation WHERE Id = @itemId;');
      return error;
    }
    await tx.request().input('itemId', sql.UniqueIdentifier, itemId)
      .input('operationType', sql.VarChar(12), stockImport)
      .input('storeImportPrice', sql.Decimal(18, 6), newPrice)
      .query(`
        UPDATE dbo.ReceivingOperation SET OperationType = @operationType, TargetId = @itemId,
          StoreImportPrice = @storeImportPrice, RecordedAt = SYSUTCDATETIME() WHERE Id = @itemId;
        UPDATE dbo.ReceivingLine SET Version = Version + 1 WHERE Id = @itemId;
      `);
    await updateOrderCompletion(tx, row.orderId!);
    return toLineResult(await readLine(tx, itemId));
  });
  if (result instanceof AppError) throw result;
  return result;
}

type ArrivalRequest = { operationId: string; version: number; missingQty: number; newPrice: number | null };
type ArrivalRow = {
  operationId: string;
  lineId: string;
  storeOperationId: string;
  missingQty: number;
  receivedQty: number;
  stockDelta: number;
  storeTargetId: string | null;
  newPrice: number | null;
  finalizedAt: Date | null;
};

async function readArrival(tx: sql.Transaction, operationId: string) {
  const { recordset } = await tx.request().input('operationId', sql.UniqueIdentifier, operationId)
    .query<ArrivalRow>(`
      SELECT OperationId AS operationId, LineId AS lineId, StoreOperationId AS storeOperationId,
        MissingQty AS missingQty, ReceivedQty AS receivedQty, StockDelta AS stockDelta,
        StoreTargetId AS storeTargetId, NewPrice AS newPrice, FinalizedAt AS finalizedAt
      FROM dbo.ReceivingArrival WHERE OperationId = @operationId;
    `);
  return recordset[0];
}

function assertArrivalRequest(arrival: ArrivalRow, itemId: string, input: ArrivalRequest) {
  if (arrival.lineId.toLowerCase() !== itemId || arrival.missingQty !== input.missingQty
    || arrival.newPrice !== input.newPrice) {
    throw conflictError('操作编号已用于另一项修改');
  }
}

function assertReceiptTarget(recordedTarget: string | null, storeTarget: string | null) {
  if (!storeTarget) throw validationError('门店库存数据库尚未配置或配置无效，请联系管理员');
  if (recordedTarget && recordedTarget.toLowerCase() !== storeTarget) {
    throw conflictError('门店库存数据库配置已变更，请联系管理员恢复原配置后重试入库');
  }
}

async function finalizeArrival(tx: sql.Transaction, arrival: ArrivalRow, orderId: string) {
  const itemId = arrival.lineId.toLowerCase();
  await tx.request()
    .input('operationId', sql.UniqueIdentifier, arrival.operationId)
    .input('itemId', sql.UniqueIdentifier, itemId)
    .input('receivedQty', sql.Decimal(18, 6), arrival.receivedQty)
    .query(`
      UPDATE dbo.ReceivingArrival SET FinalizedAt = SYSUTCDATETIME() WHERE OperationId = @operationId;
      UPDATE dbo.ReceivingLine SET ReceivedQty = @receivedQty, LastScannedAt = SYSUTCDATETIME(),
        Version = Version + 1 WHERE Id = @itemId;
    `);
  await updateOrderCompletion(tx, orderId);
  return toLineResult(await readLine(tx, itemId));
}

export async function commitReceivingArrival(
  pool: sql.ConnectionPool, itemId: string, input: ArrivalRequest, storeTarget: string | null,
  importToStore: (application: StoreImportApplication) => Promise<{ stockChanged: number }>,
  preflightStore: (application: StoreImportApplication) => Promise<void>
): Promise<ReceivingLineResult> {
  const first = await inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    const row = await readLine(tx, itemId);
    const prior = await readArrival(tx, input.operationId);
    if (prior) {
      assertArrivalRequest(prior, itemId, input);
      if (prior.finalizedAt) return toLineResult(row);
      assertReceiptTarget(prior.storeTargetId, storeTarget);
      return;
    }

    if (row.version !== input.version) throw conflictError('该商品已被更新，请查看最新实收数据后重试');
    if (row.storeImportPending || row.receiptPendingId) throw conflictError('该商品还有一笔待确认入库，请先恢复原操作');
    if (input.missingQty > row.expectedQty) throw validationError('缺少数量不能大于应收数量');
    const receivedQty = Number((row.expectedQty - input.missingQty).toFixed(6));
    if ((row.arrivalConfirmed || row.storeImported) && receivedQty <= row.receivedQty) {
      throw validationError('补到后的缺货数量必须小于上次确认的缺货数量');
    }
    const acceptedQty = Math.max(0, Number((receivedQty - row.damagedQty).toFixed(6)));
    if (acceptedQty < row.postedStockQty) throw conflictError('本次确认会减少已入库数量，请联系管理员处理库存差异');
    const stockDelta = row.directStoreImport
      ? Math.max(0, Number((acceptedQty - row.storeImportBaselineQty - row.postedStockQty).toFixed(6)))
      : 0;
    const postedStockQty = Number((row.postedStockQty + stockDelta).toFixed(6));
    if (stockDelta === 0 && input.newPrice !== null) throw validationError('本次没有可入库的数量，不能修改门店售价');
    if (stockDelta > 0) assertReceiptTarget(row.receiptStoreTargetId, storeTarget);

    const { recordset: [arrival] } = await tx.request()
      .input('operationId', sql.UniqueIdentifier, input.operationId)
      .input('itemId', sql.UniqueIdentifier, itemId)
      .input('missingQty', sql.Decimal(18, 6), input.missingQty)
      .input('receivedQty', sql.Decimal(18, 6), receivedQty)
      .input('stockDelta', sql.Decimal(18, 6), stockDelta)
      .input('postedStockQty', sql.Decimal(18, 6), postedStockQty)
      .input('storeTargetId', sql.UniqueIdentifier, stockDelta > 0 ? storeTarget : row.receiptStoreTargetId)
      .input('newPrice', sql.Decimal(18, 6), input.newPrice)
      .input('lastStorePrice', sql.Decimal(18, 6), input.newPrice ?? row.storeImportPrice)
      .query<ArrivalRow>(`
        INSERT dbo.ReceivingArrival (OperationId, LineId, MissingQty, ReceivedQty, StockDelta, PostedStockQty,
          StoreTargetId, NewPrice, LastStorePrice)
        OUTPUT inserted.OperationId AS operationId, inserted.LineId AS lineId,
          inserted.StoreOperationId AS storeOperationId, inserted.MissingQty AS missingQty,
          inserted.ReceivedQty AS receivedQty, inserted.StockDelta AS stockDelta,
          inserted.StoreTargetId AS storeTargetId, inserted.NewPrice AS newPrice, inserted.FinalizedAt AS finalizedAt
        VALUES (@operationId, @itemId, @missingQty, @receivedQty, @stockDelta, @postedStockQty,
          @storeTargetId, @newPrice, @lastStorePrice);
      `);
    if (stockDelta === 0) return finalizeArrival(tx, arrival, row.orderId!);
    await preflightStore({
      operationId: arrival.storeOperationId.toLowerCase(), line: { ...toLine(row), receivedQty },
      stockDelta, salePrice: input.newPrice,
    });
  });
  if (first) return first;

  const result = await inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    const row = await readLine(tx, itemId);
    const arrival = await readArrival(tx, input.operationId);
    if (!arrival) throw conflictError('入库申请已变更，请刷新后重试');
    assertArrivalRequest(arrival, itemId, input);
    if (arrival.finalizedAt) return toLineResult(row);
    assertReceiptTarget(arrival.storeTargetId, storeTarget);

    try {
      const applied = await importToStore({
        operationId: arrival.storeOperationId.toLowerCase(),
        line: { ...toLine(row), receivedQty: arrival.receivedQty },
        stockDelta: arrival.stockDelta,
        salePrice: arrival.newPrice,
      });
      if (applied.stockChanged !== arrival.stockDelta) {
        throw serverError('门店返回的入库数量与申请不一致，请联系管理员核对');
      }
    } catch (error) {
      if (!(error instanceof AppError) || ![403, 404, 409, 422].includes(error.httpStatus)) throw error;
      // These errors require the store service to have verified that the remote journal has no record.
      await tx.request().input('operationId', sql.UniqueIdentifier, input.operationId)
        .query('DELETE dbo.ReceivingArrival WHERE OperationId = @operationId AND FinalizedAt IS NULL;');
      return error;
    }
    return finalizeArrival(tx, arrival, row.orderId!);
  });
  if (result instanceof AppError) throw result;
  return result;
}

export function changeReceivingLine(
  pool: sql.ConnectionPool, itemId: string, input: ChangeReceivingLine
): Promise<ReceivingLineResult> {
  return inReceivingTransaction(pool, 'Exclusive', async (tx) => {
    let row = await readLine(tx, itemId);
    const receiveExpected = 'receiveExpected' in input;
    // A quick rescan must preserve any previously recorded quantity, including a recorded full shortage.
    const alreadyReceived = receiveExpected && (row.lastScannedAt !== null || row.receivedQty > 0);
    if (!(await isRecorded(tx, input.operationId, 'line', itemId)) && !alreadyReceived) {
      if ('version' in input && row.version !== input.version) {
        throw conflictError('该商品已被更新，请查看最新实收数据后重试');
      }
      let changes: ReceivingChanges;
      if (receiveExpected) {
        changes = { receivedQty: row.expectedQty };
      } else if ('missingQty' in input) {
        if (input.missingQty > row.expectedQty) throw validationError('缺少数量不能大于应收数量');
        changes = { receivedQty: Number((row.expectedQty - input.missingQty).toFixed(6)) };
      } else if ('delta' in input) {
        changes = { receivedQty: Math.max(0, row.receivedQty + input.delta) };
      } else {
        changes = input.changes;
      }
      if ((row.storeImported || row.storeImportPending || row.arrivalConfirmed || row.receiptPendingId) &&
          Object.keys(changes).some(field => !canEditPostedReceivingField(field))) {
        throw conflictError('该商品已入库或正在入库，仅可修改实核单价和备注');
      }
      if ((changes.receivedQty ?? 0) > 999999999999) throw validationError('实收数量超过范围');

      await tx.request()
        .input('itemId', sql.UniqueIdentifier, itemId)
        .input('seq', sql.Int, changes.seq ?? null)
        .input('name', sql.NVarChar(500), changes.name ?? null)
        .input('chineseName', sql.NVarChar(500), changes.chineseName ?? null)
        .input('barcode', sql.NVarChar(100), changes.barcode ?? null)
        .input('itemNo', sql.NVarChar(200), changes.itemNo ?? null)
        .input('supplier', sql.NVarChar(255), changes.supplier ?? null)
        .input('expectedQty', sql.Decimal(18, 6), changes.expectedQty ?? null)
        .input('unitPrice', sql.Decimal(18, 6), changes.unitPrice ?? null)
        .input('discountPrice', sql.Decimal(18, 6), changes.discountPrice ?? null)
        .input('unitPrice2', sql.Decimal(18, 6), changes.unitPrice2 ?? null)
        .input('receivedQty', sql.Decimal(18, 6), changes.receivedQty ?? null)
        .input('damagedQty', sql.Decimal(18, 6), changes.damagedQty ?? null)
        .input('actualBilledPrice', sql.Decimal(18, 6), changes.actualBilledPrice ?? null)
        .input('notes', sql.NVarChar(2000), changes.notes ?? null)
        .input('scan', sql.Bit, receiveExpected || 'missingQty' in input || ('scan' in input && input.scan))
        .query(`
          UPDATE dbo.ReceivingLine SET
            Sequence = COALESCE(@seq, Sequence),
            Name = COALESCE(@name, Name),
            ChineseName = COALESCE(@chineseName, ChineseName),
            Barcode = COALESCE(@barcode, Barcode),
            ItemNo = COALESCE(@itemNo, ItemNo),
            Supplier = COALESCE(@supplier, Supplier),
            ExpectedQty = COALESCE(@expectedQty, ExpectedQty),
            UnitPrice = COALESCE(@unitPrice, UnitPrice),
            DiscountPrice = COALESCE(@discountPrice, DiscountPrice),
            UnitPrice2 = COALESCE(@unitPrice2, UnitPrice2),
            PreviousStorePrice = CASE WHEN @barcode <> Barcode OR @unitPrice = PreviousStorePrice
              THEN NULL ELSE PreviousStorePrice END,
            ReceivedQty = COALESCE(@receivedQty, ReceivedQty),
            DamagedQty = COALESCE(@damagedQty, DamagedQty),
            ActualBilledPrice = COALESCE(@actualBilledPrice, ActualBilledPrice),
            Notes = COALESCE(@notes, Notes),
            LastScannedAt = CASE WHEN @scan = 1 THEN SYSUTCDATETIME() ELSE LastScannedAt END,
            Version = Version + 1
          WHERE Id = @itemId;
        `);
      await updateOrderCompletion(tx, row.orderId!);
      await recordOperation(tx, input.operationId, 'line', itemId);
      row = await readLine(tx, itemId);
    }
    return toLineResult(row);
  });
}
