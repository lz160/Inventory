IF OBJECT_ID(N'dbo.ReceivingArrival', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ReceivingArrival (
    OperationId uniqueidentifier NOT NULL PRIMARY KEY,
    StoreOperationId uniqueidentifier NOT NULL DEFAULT NEWID() UNIQUE,
    LineId uniqueidentifier NOT NULL REFERENCES dbo.ReceivingLine(Id) ON DELETE CASCADE,
    ArrivalNumber bigint IDENTITY NOT NULL UNIQUE,
    MissingQty decimal(18,6) NOT NULL CHECK (MissingQty >= 0),
    ReceivedQty decimal(18,6) NOT NULL CHECK (ReceivedQty >= 0),
    StockDelta decimal(18,6) NOT NULL CHECK (StockDelta >= 0),
    PostedStockQty decimal(18,6) NOT NULL,
    StoreTargetId uniqueidentifier NULL,
    NewPrice decimal(18,6) NULL,
    LastStorePrice decimal(18,6) NULL,
    FinalizedAt datetime2(3) NULL,
    CONSTRAINT CK_ReceivingArrival_PostedStock CHECK (PostedStockQty >= StockDelta),
    CONSTRAINT CK_ReceivingArrival_StockTarget CHECK (
      (StockDelta = 0 AND NewPrice IS NULL) OR (StockDelta > 0 AND StoreTargetId IS NOT NULL)
    )
  );
  CREATE UNIQUE INDEX UX_ReceivingArrival_Pending ON dbo.ReceivingArrival (LineId)
    INCLUDE (FinalizedAt, OperationId, MissingQty, NewPrice) WHERE FinalizedAt IS NULL;
  CREATE INDEX IX_ReceivingArrival_Line ON dbo.ReceivingArrival (LineId, ArrivalNumber DESC)
    INCLUDE (FinalizedAt, OperationId, PostedStockQty, StoreTargetId, LastStorePrice);
END;
