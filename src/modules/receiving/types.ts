import type { PurchaseItem, PurchaseOrder } from '../../utils/reconciliation';

export type ReceivingLine = PurchaseItem & {
  version: number;
  previousStorePrice: number | null;
  storeImported?: boolean;
  storeImportPending?: 'keep' | 'adjust';
  storeImportPrice?: number | null;
  directStoreImport?: boolean;
  arrivalConfirmed?: boolean;
  postedStockQty?: number;
  storeImportBaselineQty?: number;
  storeFailure?: { reason: string; failedAt: string; operationId?: string; missingQty?: number; newPrice: number | null };
  storeLastImportedAt?: string;
  storeReceiptPending?: { operationId: string; missingQty: number; newPrice: number | null };
};
export type ReceivingOrder = Omit<PurchaseOrder, 'items'> & {
  version: number;
  items: ReceivingLine[];
  directStoreImport?: boolean;
};

export type ReceivingChanges = Partial<ImportedLine & Pick<PurchaseItem, 'receivedQty' | 'damagedQty' | 'notes'>>;

export type ReceivingMode = 'new_order' | 'replace' | 'append';

export type ImportedLine = Pick<
  PurchaseItem,
  'seq' | 'name' | 'chineseName' | 'unitPrice' | 'discountPrice' | 'barcode' |
  'expectedQty' | 'itemNo' | 'supplier' | 'actualBilledPrice'
> & { unitPrice2: number };

export interface ImportReceivingOrder {
  operationId: string;
  mode: ReceivingMode;
  title: string;
  orderId?: string;
  version?: number;
  items: ImportedLine[];
}

export type PendingImportedLine = Omit<ImportedLine, 'unitPrice'> & { unitPrice: number | null };
export type PendingImportLine = Omit<PurchaseItem, 'unitPrice'> & { unitPrice: number | null };
export type PendingImportReceivingOrder = Omit<ImportReceivingOrder, 'items'> & {
  items: PendingImportedLine[];
};

export interface PendingReceivingOrder {
  id: string;
  title: string;
  createdAt: string;
  mode: ReceivingMode;
  orderId?: string;
  items: PendingImportLine[];
}

export type PendingPriceSelection = { line: number; price: number };

export interface ReceivingPriceQuote {
  barcode: string;
  price: number | null;
  quantity: number | null;
}

export interface ConfirmPendingReceivingOrder {
  operationId: string;
  storePrices: PendingPriceSelection[];
  manualPrices?: PendingPriceSelection[];
  filePrices?: PendingPriceSelection[];
}

export type ChangeReceivingLine = {
  operationId: string;
} & (
  { delta: number; scan: boolean } |
  { receiveExpected: true } |
  { missingQty: number; version: number } |
  { changes: ReceivingChanges; version: number }
);

export interface ReceivingArrivalInput {
  operationId: string;
  version: number;
  missingQty: number;
  newPrice: number | null;
}

export interface ReceivingLineResult {
  item: ReceivingLine;
  orderId: string;
  version: number;
  completedAt?: string;
}
