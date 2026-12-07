SET QUOTED_IDENTIFIER ON;

IF OBJECT_ID(N'dbo.ReceivingPending', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ReceivingPending (
    Id uniqueidentifier NOT NULL PRIMARY KEY,
    CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    Payload nvarchar(max) NULL,
    ConfirmedOrderId uniqueidentifier NULL,
    CONSTRAINT CK_ReceivingPending_State CHECK (
      (Payload IS NOT NULL AND ISJSON(Payload) = 1 AND ConfirmedOrderId IS NULL)
      OR (Payload IS NULL AND ConfirmedOrderId IS NOT NULL)
    )
  );
  CREATE INDEX IX_ReceivingPending_Active ON dbo.ReceivingPending (CreatedAt, Id)
    INCLUDE (ConfirmedOrderId) WHERE ConfirmedOrderId IS NULL;
END;
