import type { PurchaseItem } from '../../utils/reconciliation';
import type { PendingImportLine, PendingReceivingOrder, ReceivingLineResult, ReceivingOrder } from './types';

type Order = ReceivingOrder | PendingReceivingOrder;
export type ReceivingPayload = Order | Order[] | ReceivingLineResult;

function withoutCost<T extends PurchaseItem | PendingImportLine>(line: T): T {
  const visible = { ...line };
  delete visible.unitPrice2;
  return visible;
}

function orderWithoutCost<T extends Order>(order: T): T {
  const visible = { ...order };
  visible.items = visible.items.map(withoutCost);
  return visible;
}

export function receivingPayloadForRole(payload: ReceivingPayload, canViewCost: boolean): ReceivingPayload {
  if (canViewCost) return payload;
  if (Array.isArray(payload)) return payload.map(orderWithoutCost);
  if ('item' in payload) return { ...payload, item: withoutCost(payload.item) };
  return orderWithoutCost(payload);
}
