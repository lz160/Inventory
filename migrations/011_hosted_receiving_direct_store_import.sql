IF COL_LENGTH(N'dbo.ReceivingOrder', N'DirectStoreImport') IS NULL
  ALTER TABLE dbo.ReceivingOrder ADD DirectStoreImport bit NOT NULL
    CONSTRAINT DF_ReceivingOrder_DirectStoreImport DEFAULT (0);

IF COL_LENGTH(N'dbo.ReceivingLine', N'StoreImportBaselineQty') IS NULL
  ALTER TABLE dbo.ReceivingLine ADD StoreImportBaselineQty decimal(18,6) NOT NULL
    CONSTRAINT DF_ReceivingLine_StoreImportBaselineQty DEFAULT (0)
    CONSTRAINT CK_ReceivingLine_StoreImportBaselineQty CHECK (StoreImportBaselineQty >= 0);
