import sql from 'mssql';
import { getActiveStoreId, getInventoryTable, getMssqlPool } from '../../core/db/pool';
import { AppError, conflictError, forbiddenError, serverError, validationError } from '../../core/http/envelope';
import { getG1CreateDefaults, G1_COLUMNS } from '../inventory/types';
import { bindMssqlField } from '../inventory/repository';
import { isStoreImportPrice } from './storeImportPrice';
import type { ReceivingLine } from './types';
import { receivingId } from './validation';

export type StoreImportResult = { stockChanged: number; priceChanged: boolean };
export type StoreImportApplication = {
  operationId: string;
  line: ReceivingLine;
  stockDelta: number;
  salePrice: number | null;
};
type ProductSnapshot = { stock: number | null; price: number | null; cost?: number | null };
type InventoryTable = ReturnType<typeof getInventoryTable>;
type InventoryColumn = { name: string; type: string; writable: boolean; required: boolean };

const journal = '[dbo].[ImsReceivingInventoryImport]';
const textTypes = new Set(['varchar', 'char', 'nvarchar', 'nchar']);
const numberTypes = new Set(['decimal', 'numeric', 'real', 'float', 'money', 'smallmoney', 'int', 'smallint', 'tinyint']);

function requireActiveStore(storeId: number) {
  if (!Number.isSafeInteger(storeId) || storeId < 1 || getActiveStoreId() !== storeId) {
    throw conflictError('当前门店已切换，请刷新进货单后重试。');
  }
}

function importBarcode(line: ReceivingLine) {
  const barcode = line.barcode.trim();
  if (!/^\d{1,13}$/.test(barcode)) throw validationError('门店导入需要 1 至 13 位数字条码。');
  return barcode;
}

function validateApplicationQuantityAndPrice(quantity: number, price: number | null) {
  if (!isStoreImportPrice(quantity) || quantity <= 0) {
    throw validationError('本次入库数量必须大于 0，最多保留 6 位小数');
  }
  if (price !== null && !isStoreImportPrice(price)) {
    throw validationError('请输入有效的新售价，最多保留 6 位小数');
  }
}

function importCost(line: ReceivingLine): number | null {
  // Existing imports represent a blank 单价2 as zero.
  if (!line.unitPrice2) return null;
  if (!isStoreImportPrice(line.unitPrice2)) throw validationError('货单单价2不是有效的金额');
  return Number(line.unitPrice2.toFixed(4));
}

function requireNewProductPrice(newPrice: number | null, line: ReceivingLine): number {
  const price = newPrice ?? line.unitPrice;
  if (!isStoreImportPrice(price) || (newPrice === null && price <= 0)) {
    throw conflictError('门店没有此条码，请输入新售价后再导入。');
  }
  return price;
}

async function readRecordedImport(tx: sql.Transaction, id: string) {
  const { recordset } = await tx.request().input('id', sql.UniqueIdentifier, id)
    .query<StoreImportResult>(`
      SELECT TOP (2) StockChanged AS stockChanged, PriceChanged AS priceChanged
      FROM ${journal} WITH (UPDLOCK, HOLDLOCK) WHERE LineId = @id;
    `);
  if (recordset.length > 1) throw serverError('门店入库记录重复，暂不能确认结果。请联系管理员检查。');
  return recordset[0];
}

async function getInventoryColumns(tx: sql.Transaction, table: InventoryTable) {
  const { recordset } = await tx.request().input('table', sql.NVarChar(128), table)
    .query<InventoryColumn>(`
      SELECT name, TYPE_NAME(system_type_id) AS type,
        CAST(CASE WHEN is_computed = 0 AND is_identity = 0 AND generated_always_type = 0
          AND system_type_id <> 189 THEN 1 ELSE 0 END AS bit) AS writable,
        CAST(CASE WHEN is_nullable = 0 AND default_object_id = 0 AND is_computed = 0
          AND is_identity = 0 AND generated_always_type = 0 AND system_type_id <> 189
          THEN 1 ELSE 0 END AS bit) AS required
      FROM sys.columns WHERE object_id = OBJECT_ID(@table, 'U');
    `);
  const columns = new Map(recordset.map((column) => [column.name.toLowerCase(), column]));
  const barcode = columns.get('barcode');
  const stock = columns.get('surplus');
  const price = columns.get('cena');
  if (!barcode || !textTypes.has(barcode.type) || !stock?.writable || !numberTypes.has(stock.type)
    || !price || !numberTypes.has(price.type)) {
    throw conflictError('门店商品表的条码、库存或售价字段不兼容。请联系管理员检查库存表。');
  }
  return columns;
}

async function readProduct(
  connection: sql.Transaction | sql.ConnectionPool, table: InventoryTable, barcode: string, lock = false, includeCost = false
) {
  const { recordset } = await connection.request().input('barcode', sql.VarChar(13), barcode)
    .query<ProductSnapshot>(`
      SELECT TOP (2) Surplus AS stock, Cena AS price${includeCost ? ', Cena2 AS cost' : ''}
      FROM ${table}${lock ? ' WITH (UPDLOCK, HOLDLOCK)' : ''}
      WHERE TRIM(Barcode) = @barcode;
    `);
  if (recordset.length > 1) throw conflictError('门店有多个商品使用相同条码。请在门店库存中处理重复商品后重试。');
  return recordset[0];
}

async function insertProduct(
  tx: sql.Transaction, table: InventoryTable, columns: Map<string, InventoryColumn>,
  line: ReceivingLine, barcode: string, quantity: number, newPrice: number, cost: number | null
) {
  const sourceName = line.name.trim();
  const chineseName = line.chineseName?.trim();
  const name = sourceName && chineseName && chineseName !== sourceName && !sourceName.includes('|')
    ? `${sourceName}|${chineseName}`
    : sourceName;
  if (!name || name.length > 510) throw validationError('新品名称（含中文名）不能为空且不能超过 510 个字符。');
  if (['nazov', 'kod', 'supplier'].some((column) => !textTypes.has(columns.get(column)?.type ?? ''))) {
    throw conflictError('门店商品表无法保存新品名称、货号或供应商。请先在门店库存新增该条码，再返回验货导入。');
  }
  const fields = G1_COLUMNS.filter(column => columns.get(column.toLowerCase())?.writable);
  const inserted = new Set(fields.map((column) => column.toLowerCase()));
  if (['barcode', 'nazov', 'kod', 'supplier', 'surplus', 'mnozstvo', 'cena'].some(column => !inserted.has(column))
    || [...columns].some(([name, column]) => column.required && !inserted.has(name))) {
    throw conflictError('门店商品表缺少自动建品所需字段或默认值。请先在门店库存新增该条码，再返回验货导入。');
  }

  const kod = line.itemNo.trim();
  const supplier = line.supplier.trim();
  const product = {
    ...getG1CreateDefaults(new Date().toISOString()),
    Barcode: barcode, Nazov: name, Kod: kod, Supplier: supplier,
    Surplus: quantity, Mnozstvo: quantity, LastInstallQty: quantity,
    Cena: newPrice, Cena2: cost ?? 0, WarningAt: 1, NotNewForCloud: 0, IsUpdateCloud: 1,
  };
  const request = tx.request();
  const values = fields.map((column, index) => {
    const parameter = column === 'Barcode' ? 'barcode' : `p${index}`;
    bindMssqlField(request, parameter, column, product[column]);
    return `@${parameter}`;
  });
  const { recordset } = await request.query<{ name: string; kod: string; supplier: string }>(`
      INSERT INTO ${table} (${fields.join(', ')})
      VALUES (${values.join(', ')});
      SELECT TOP (1) Nazov AS name, Kod AS kod, Supplier AS supplier
      FROM ${table} WHERE TRIM(Barcode) = @barcode;
    `);
  const saved = recordset[0];
  if (saved?.name?.trimEnd() !== name || saved.kod?.trimEnd() !== kod || saved.supplier?.trimEnd() !== supplier) {
    throw conflictError('门店商品表无法完整保存新品资料。请在门店库存建立商品后重试。');
  }
}

function importError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const { number } = (error ?? {}) as { number?: number };
  if (number === 229 || number === 230) {
    return forbiddenError('门店数据库账号没有此次导入所需的库存或导入记录写入权限。请联系管理员配置权限。');
  }
  if (number === 208 || number === 207) {
    return conflictError('门店未配置兼容的库存表或导入记录表。请联系管理员完成配置后重试。');
  }
  if (number === 515 || number === 547 || number === 8152 || number === 2628 || number === 8115) {
    return conflictError('门店库存表拒绝了商品资料、库存或售价。请在门店检查字段长度、数值范围及必填项后重试。');
  }
  if (number === 2601 || number === 2627 || number === 1205 || number === 1222) {
    return conflictError('门店库存正在更新或有相同条码。请刷新门店商品后重试。');
  }
  return serverError('暂时无法写入门店库存。请检查门店数据库连接后重试。');
}

// Only call before creating a new hosted intent; once one exists, its state depends on the journal.
export async function preflightReceivingStoreApplication(
  application: StoreImportApplication, storeId: number
): Promise<void> {
  requireActiveStore(storeId);
  const { line, salePrice: newPrice } = application;
  validateApplicationQuantityAndPrice(application.stockDelta, newPrice);
  const barcode = importBarcode(line);
  const table = getInventoryTable();
  try {
    const pool = await getMssqlPool('sklad');
    const { recordset } = await pool.request()
      .input('journal', sql.NVarChar(128), journal)
      .input('inventory', sql.NVarChar(128), table)
      .query<{
        journalReady: boolean;
        journalRead: number | null;
        journalInsert: number | null;
        inventoryRead: number | null;
        inventoryInsert: number | null;
        stockUpdate: number | null;
        priceUpdate: number | null;
        costUpdate: number | null;
        costExists: number;
      }>(`
        SELECT CAST(CASE WHEN OBJECT_ID(@journal, 'U') IS NOT NULL
          AND COL_LENGTH(@journal, 'LineId') IS NOT NULL
          AND COL_LENGTH(@journal, 'StockChanged') IS NOT NULL
          AND COL_LENGTH(@journal, 'PriceChanged') IS NOT NULL
          THEN 1 ELSE 0 END AS bit) AS journalReady,
          HAS_PERMS_BY_NAME(@journal, 'OBJECT', 'SELECT') AS journalRead,
          HAS_PERMS_BY_NAME(@journal, 'OBJECT', 'INSERT') AS journalInsert,
          HAS_PERMS_BY_NAME(@inventory, 'OBJECT', 'SELECT') AS inventoryRead,
          HAS_PERMS_BY_NAME(@inventory, 'OBJECT', 'INSERT') AS inventoryInsert,
          HAS_PERMS_BY_NAME(@inventory, 'OBJECT', 'UPDATE', 'Surplus', 'COLUMN') AS stockUpdate,
          HAS_PERMS_BY_NAME(@inventory, 'OBJECT', 'UPDATE', 'Cena', 'COLUMN') AS priceUpdate,
          HAS_PERMS_BY_NAME(@inventory, 'OBJECT', 'UPDATE', 'Cena2', 'COLUMN') AS costUpdate,
          CASE WHEN COL_LENGTH(@inventory, 'Cena2') IS NULL THEN 0 ELSE 1 END AS costExists;
      `);
    const permissions = recordset[0];
    if (!permissions?.journalReady) {
      throw conflictError('门店尚未配置入库记录表。请联系管理员在门店库存数据库安装入库记录表并授权。');
    }
    if (permissions.journalRead !== 1 || permissions.journalInsert !== 1) {
      throw forbiddenError('门店数据库账号无法读取或写入入库记录。请联系管理员配置权限。');
    }
    if (permissions.inventoryRead !== 1) {
      throw forbiddenError('门店数据库账号无法读取库存商品。请联系管理员配置权限。');
    }
    const cost = importCost(line);
    if (cost !== null && !permissions.costExists) throw conflictError('门店商品表缺少 Cena2 字段');
    const current = await readProduct(pool, table, barcode);
    if (current && cost !== null && permissions.costUpdate !== 1) {
      throw forbiddenError('门店数据库账号没有更新 Cena2 的权限');
    }
    if (current) {
      if (permissions.stockUpdate !== 1 || (newPrice !== null && current.price !== newPrice && permissions.priceUpdate !== 1)) {
        throw forbiddenError('门店数据库账号没有更新库存或售价所需的权限。请联系管理员配置权限。');
      }
    } else {
      requireNewProductPrice(newPrice, line);
      if (permissions.inventoryInsert !== 1) {
        throw forbiddenError('门店数据库账号不能新增商品。请在门店库存建品后再导入。');
      }
    }
  } catch (error) {
    throw importError(error);
  }
}

export async function applyReceivingStoreApplication(
  application: StoreImportApplication, storeId: number
): Promise<StoreImportResult> {
  requireActiveStore(storeId);
  // The store schema calls its key LineId. New applications use a unique operation
  // ID, while unresolved applications from the previous flow keep the original ID.
  const id = receivingId(application.operationId);
  const { line, stockDelta: quantity, salePrice: newPrice } = application;
  const table = getInventoryTable();
  let tx: sql.Transaction | undefined;
  let committing = false;
  let journalChecked = false;

  try {
    tx = new sql.Transaction(await getMssqlPool('sklad'));
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const recorded = await readRecordedImport(tx, id);
    if (recorded) {
      committing = true;
      await tx.commit();
      return recorded;
    }
    journalChecked = true;

    const barcode = importBarcode(line);
    validateApplicationQuantityAndPrice(quantity, newPrice);
    const columns = await getInventoryColumns(tx, table);
    const cost = importCost(line);
    const costColumn = columns.get('cena2');
    if (cost !== null && (!costColumn?.writable || !numberTypes.has(costColumn.type))) {
      throw conflictError('门店库存的 Cena2 字段不可写入金额');
    }
    const current = await readProduct(tx, table, barcode, true);

    const targetPrice = current ? newPrice ?? current.price : requireNewProductPrice(newPrice, line);
    const priceChanged = Boolean(current && newPrice !== null && current.price !== newPrice);
    if (priceChanged && !columns.get('cena')?.writable) {
      throw conflictError('门店售价字段不可编辑。请取消修改售价或联系门店管理员。');
    }
    if (current) {
      const request = tx.request()
        .input('barcode', sql.VarChar(13), barcode)
        .input('quantity', sql.Decimal(18, 6), quantity);
      if (priceChanged) request.input('price', sql.Decimal(18, 6), newPrice);
      if (cost !== null) request.input('cost', sql.Decimal(18, 4), cost);
      await request.query(`
        UPDATE ${table} SET Surplus = CASE WHEN Surplus > 0 THEN Surplus ELSE 0 END + @quantity${priceChanged ? ', Cena = @price' : ''}${cost === null ? '' : ', Cena2 = @cost'}
        WHERE TRIM(Barcode) = @barcode;
      `);
    } else {
      await insertProduct(tx, table, columns, line, barcode, quantity, targetPrice!, cost);
    }

    const updated = await readProduct(tx, table, barcode, true, cost !== null);
    const startingStock = Math.max(0, current?.stock ?? 0);
    const difference = Number(updated?.stock) - startingStock;
    if (updated?.stock == null || !Number.isFinite(difference) || difference <= 0
      || Math.abs(difference - quantity) > Math.max(0.000001, quantity * 0.000001)
      || updated.price !== targetPrice
      || (cost !== null && updated.cost !== cost)) {
      throw conflictError('门店库存表无法保存本次库存数量、售价或单价2，请检查门店字段的精度和设置。');
    }
    await tx.request()
      .input('id', sql.UniqueIdentifier, id)
      .input('quantity', sql.Decimal(18, 6), quantity)
      .input('priceChanged', sql.Bit, priceChanged)
      .query(`INSERT INTO ${journal} (LineId, StockChanged, PriceChanged) VALUES (@id, @quantity, @priceChanged);`);
    const saved = await readRecordedImport(tx, id);
    if (!saved || saved.stockChanged !== quantity || saved.priceChanged !== priceChanged) {
      throw conflictError('门店入库记录保存失败，库存修改已取消。请联系管理员检查入库记录表。');
    }
    committing = true;
    await tx.commit();
    return saved;
  } catch (error) {
    await tx?.rollback().catch(() => undefined);
    if (committing) throw serverError('暂时无法确认门店库存导入结果，请在同一门店重试核对。');
    const mapped = importError(error);
    // An unreadable journal cannot distinguish a new request from a previous committed attempt.
    throw journalChecked ? mapped : serverError(mapped.message);
  }
}

function legacyImportApplication(line: ReceivingLine, salePrice: number | null): StoreImportApplication {
  const stockDelta = line.damagedQty < 0 ? NaN : Number((line.receivedQty - line.damagedQty).toFixed(6));
  return { operationId: line.id, line, stockDelta, salePrice };
}

export function preflightReceivingStoreImport(line: ReceivingLine, newPrice: number | null, storeId: number) {
  return preflightReceivingStoreApplication(legacyImportApplication(line, newPrice), storeId);
}

export function importReceivingLineToStore(line: ReceivingLine, newPrice: number | null, storeId: number) {
  return applyReceivingStoreApplication(legacyImportApplication(line, newPrice), storeId);
}
