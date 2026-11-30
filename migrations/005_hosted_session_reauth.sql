-- Leave earlier sessions unverified so the next privileged request requires a password.
IF COL_LENGTH(N'dbo.user_sessions', N'password_verified_at') IS NULL
  ALTER TABLE dbo.user_sessions ADD password_verified_at varchar(24) NULL;
