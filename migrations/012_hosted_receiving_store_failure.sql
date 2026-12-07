IF OBJECT_ID(N'dbo.ReceivingStoreFailure', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ReceivingStoreFailure (
    LineId uniqueidentifier NOT NULL CONSTRAINT PK_ReceivingStoreFailure PRIMARY KEY
      CONSTRAINT FK_ReceivingStoreFailure_Line REFERENCES dbo.ReceivingLine(Id) ON DELETE CASCADE,
    LineVersion int NOT NULL,
    OperationId uniqueidentifier NULL,
    MissingQty decimal(18,6) NULL,
    NewPrice decimal(18,6) NULL,
    Reason nvarchar(500) NOT NULL,
    FailedAt datetime2(3) NOT NULL CONSTRAINT DF_ReceivingStoreFailure_FailedAt DEFAULT SYSUTCDATETIME()
  );
END;
