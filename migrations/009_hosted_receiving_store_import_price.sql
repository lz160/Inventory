IF COL_LENGTH(N'dbo.ReceivingOperation', N'StoreImportPrice') IS NULL
  ALTER TABLE dbo.ReceivingOperation ADD StoreImportPrice decimal(18,6) NULL;
