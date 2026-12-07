IF COL_LENGTH(N'dbo.ReceivingLine', N'PreviousStorePrice') IS NULL
  ALTER TABLE dbo.ReceivingLine ADD PreviousStorePrice decimal(18,6) NULL;
