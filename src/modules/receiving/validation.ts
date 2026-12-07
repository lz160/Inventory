import { validationError } from '../../core/http/envelope';
import { isStoreImportPrice } from './storeImportPrice';
import { isReceivingLineNumber, receivingLineNumberFields, receivingLineTextFields } from './lineFields';
import type {
  ChangeReceivingLine, ConfirmPendingReceivingOrder, ImportReceivingOrder, ImportedLine,
  PendingImportedLine, PendingImportReceivingOrder, PendingPriceSelection, ReceivingArrivalInput, ReceivingChanges,
} from './types';

const maxPendingLines = 10_000;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw validationError('进货单数据格式无效');
  }
  return value as Record<string, unknown>;
}

export function receivingId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw validationError('进货单操作编号无效');
  }
  return value.toLowerCase();
}

function string(value: unknown, max: number, field: string, required = false): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw validationError(`${field}须为${required ? '非空且' : ''}不超过 ${max} 个字符的文本`);
  }
  return value;
}

function number(value: unknown, field: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > 999999999999) {
    throw validationError(`${field}数值无效`);
  }
  return value;
}

export function receivingVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw validationError('缺少有效的数据版本，请刷新后重试');
  }
  return value;
}

function importedLine(value: unknown, allowMissingPrice: false): ImportedLine;
function importedLine(value: unknown, allowMissingPrice: true): PendingImportedLine;
function importedLine(value: unknown, allowMissingPrice: boolean): PendingImportedLine {
  const line = record(value);
  const seq = line.seq;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < -2147483648 || seq > 2147483647) {
    throw validationError('商品序号无效');
  }
  return {
    seq,
    name: string(line.name, 500, '品名', true),
    chineseName: string(line.chineseName, 500, '中文品名'),
    unitPrice: allowMissingPrice && line.unitPrice === null ? null : number(line.unitPrice, '单价', -999999999999),
    discountPrice: number(line.discountPrice, '优惠价', -999999999999),
    barcode: string(line.barcode, 100, '条码'),
    expectedQty: number(line.expectedQty, '应收数量'),
    itemNo: string(line.itemNo, 200, '货号'),
    unitPrice2: number(line.unitPrice2, '单价2', -999999999999),
    supplier: string(line.supplier, 255, '供应商'),
    actualBilledPrice: number(line.actualBilledPrice, '实核单价', -999999999999),
  };
}

function validateImport<T>(
  value: unknown, parseLine: (line: unknown) => T, maxLines?: number
): Omit<ImportReceivingOrder, 'items'> & { items: T[] } {
  const body = record(value);
  if (body.mode !== 'new_order' && body.mode !== 'append' && body.mode !== 'replace') {
    throw validationError('无效的导入模式');
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw validationError('请导入至少一项商品');
  }
  if (maxLines !== undefined && body.items.length > maxLines) {
    throw validationError(`单次最多导入 ${maxLines} 项商品`);
  }
  if (body.mode !== 'new_order' && !body.orderId) {
    throw validationError('请先选择进货单');
  }
  return {
    operationId: receivingId(body.operationId),
    mode: body.mode,
    title: string(body.title, 255, '进货单标题', true).trim(),
    orderId: body.mode === 'new_order' ? undefined : receivingId(body.orderId),
    version: body.mode === 'replace' ? receivingVersion(body.version) : undefined,
    items: body.items.map(parseLine),
  };
}

export function validateReceivingImport(value: unknown): ImportReceivingOrder {
  return validateImport(value, (line) => importedLine(line, false));
}

export function validatePendingReceivingImport(value: unknown): PendingImportReceivingOrder {
  return validateImport(value, (line) => importedLine(line, true), maxPendingLines);
}

export function validatePendingReceivingConfirmation(value: unknown): ConfirmPendingReceivingOrder {
  const body = record(value);
  const operationId = receivingId(body.operationId);
  const seen = new Set<number>();
  function parsePrices(value: unknown, label: string): PendingPriceSelection[] {
    if (!Array.isArray(value) || value.length > maxPendingLines) {
      throw validationError(`${label}无效`);
    }
    return value.map((value) => {
      const choice = record(value);
      const line = choice.line;
      if (typeof line !== 'number' || !Number.isInteger(line) || line < 0 || line >= maxPendingLines || seen.has(line)) {
        throw validationError('售价选择包含无效或重复的商品行');
      }
      seen.add(line);
      return { line, price: number(choice.price, label, -999999999999) };
    });
  }
  const confirmation: ConfirmPendingReceivingOrder = { operationId, storePrices: parsePrices(body.storePrices, '门店售价') };
  if (body.manualPrices !== undefined) confirmation.manualPrices = parsePrices(body.manualPrices, '手填售价');
  if (body.filePrices !== undefined) confirmation.filePrices = parsePrices(body.filePrices, '原门店售价');
  return confirmation;
}

export function validateReceivingStoreImport(value: unknown) {
  const body = record(value);
  const version = receivingVersion(body.version);
  const newPrice = body.newPrice;
  if (newPrice === undefined) throw validationError('请刷新页面后再导入门店数据库');
  if (newPrice !== null && !isStoreImportPrice(newPrice)) {
    throw validationError('请输入有效的新售价，最多保留 6 位小数');
  }
  return { version, newPrice };
}

export function validateReceivingArrival(value: unknown): ReceivingArrivalInput {
  const body = record(value);
  const { version, newPrice } = validateReceivingStoreImport(body);
  const missingQty = number(body.missingQty, '缺少数量');
  if (Number(missingQty.toFixed(6)) !== missingQty) throw validationError('缺少数量最多保留 6 位小数');
  return { operationId: receivingId(body.operationId), version, missingQty, newPrice };
}

export function validateReceivingLineChange(value: unknown): ChangeReceivingLine {
  const body = record(value);
  const operationId = receivingId(body.operationId);
  if (body.receiveExpected === true) return { operationId, receiveExpected: true };
  if (body.missingQty !== undefined) {
    const missingQty = number(body.missingQty, '缺少数量');
    if (Number(missingQty.toFixed(6)) !== missingQty) throw validationError('缺少数量最多保留 6 位小数');
    return { operationId, missingQty, version: receivingVersion(body.version) };
  }
  if (body.delta !== undefined) {
    const delta = number(body.delta, '数量调整', -999999999999);
    if (delta === 0 || !Number.isInteger(delta) || (body.scan === true && delta < 0)) {
      throw validationError('数量调整无效');
    }
    return { operationId, delta, scan: body.scan === true };
  }

  const input = record(body.changes);
  const changes: ReceivingChanges = {};
  for (const field of receivingLineTextFields) {
    if (field.key in input) {
      const value = string(input[field.key], field.maxLength, field.zh, field.required);
      changes[field.key] = field.key === 'notes' ? value : value.trim();
    }
  }
  for (const field of receivingLineNumberFields) {
    if (field.key in input) {
      const value = input[field.key];
      if (!isReceivingLineNumber(field, value)) throw validationError(`${field.zh}数值无效`);
      changes[field.key] = value;
    }
  }
  if (!Object.keys(changes).length) throw validationError('没有可保存的验货更改');
  return { operationId, changes, version: receivingVersion(body.version) };
}
