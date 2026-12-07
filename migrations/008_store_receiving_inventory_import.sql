-- Run in each shop's inventory database (SKLAD), separately from the hosted
-- receiving database. The inventory login needs SELECT and INSERT on this table.
IF OBJECT_ID(N'dbo.ImsReceivingInventoryImport', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ImsReceivingInventoryImport (
    LineId uniqueidentifier NOT NULL PRIMARY KEY,
    StockChanged decimal(18,6) NOT NULL CHECK (StockChanged > 0),
    PriceChanged bit NOT NULL,
    ImportedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
  );
END;
