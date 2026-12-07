export type StocktakeStatus = 'open' | 'submitted';
export type StocktakeSyncStatus = 'unverified' | 'pending' | 'failed' | 'synced';
export type StocktakeSyncError =
  | 'inventory_unavailable' | 'inventory_write' | 'product_missing' | 'duplicate_barcode'
  | 'verification_required' | 'recount_required' | 'target_changed';

export interface StocktakeHead {
  Id: number;
  Name: string;
  CountDate: string;
  CreatedBy: string;
  Status: StocktakeStatus;
  SyncedToG1: string | null;
}

export interface StocktakeListRow extends StocktakeHead {
  LineCount: number;
  DiffCount: number;
}

export interface StocktakeLine {
  Id: number;
  StocktakeId: number;
  Barcode: string;
  Nazov: string | null;
  SystemQty: number;
  CountedQty: number;
  Variance: number;
  WarningAt: number | null;
  Notes?: string | null;
  SyncStatus: StocktakeSyncStatus;
  SyncError: StocktakeSyncError | null;
  SyncUpdatedAt: string | null;
}

export interface UpsertStocktakeLineInput {
  barcode: string;
  countedQty: number;
  warningAt?: number | null;
  notes?: string | null;
}
