-- Run in each configured store's SaleData database before deploying the stocktake app.
-- Existing lines keep NULL status because the old application did not track success.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.StocktakeLine', N'U') IS NULL
  THROW 50001, 'The SaleData stocktake tables must be installed first', 1;

IF COL_LENGTH(N'dbo.StocktakeLine', N'SyncStatus') IS NULL
  ALTER TABLE dbo.StocktakeLine ADD SyncStatus varchar(12) NULL
    CONSTRAINT CK_StocktakeLine_SyncStatus CHECK (SyncStatus IN ('pending', 'failed', 'synced'));
IF COL_LENGTH(N'dbo.StocktakeLine', N'SyncError') IS NULL
  ALTER TABLE dbo.StocktakeLine ADD SyncError varchar(30) NULL;
IF COL_LENGTH(N'dbo.StocktakeLine', N'SyncUpdatedAt') IS NULL
  ALTER TABLE dbo.StocktakeLine ADD SyncUpdatedAt datetime2(3) NULL;
IF COL_LENGTH(N'dbo.StocktakeLine', N'SyncOperationId') IS NULL
  ALTER TABLE dbo.StocktakeLine ADD SyncOperationId uniqueidentifier NULL;
IF COL_LENGTH(N'dbo.StocktakeLine', N'SyncTarget') IS NULL
  ALTER TABLE dbo.StocktakeLine ADD SyncTarget varchar(64) NULL;
IF COL_LENGTH(N'dbo.StocktakeLine', N'SyncWarningAt') IS NULL
  ALTER TABLE dbo.StocktakeLine ADD SyncWarningAt smallint NULL;

COMMIT;
