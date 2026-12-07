import { createHash, randomUUID } from 'node:crypto';
import sql from 'mssql';
import { getEffectiveMssqlConfig, getInventoryTable, getMssqlPool } from '../../core/db/pool';
import { SqliteSandbox } from '../../core/db/sqliteSandbox';
import { conflictError, notFoundError, serverError, validationError } from '../../core/http/envelope';
import { StocktakeHead, StocktakeLine, StocktakeListRow, StocktakeSyncError } from './types';

type Count = {
  stocktakeId: number;
  barcode: string;
  nazov: string;
  systemQty: number;
  countedQty: number;
  variance: number;
  warningAt: number | null;
  hasWarningAt: boolean;
  notes: string | null;
};

export interface StocktakeRepository {
  createStocktake(name: string, createdBy: string): Promise<StocktakeHead>;
  listStocktakes(): Promise<StocktakeListRow[]>;
  getStocktakeById(id: number): Promise<StocktakeHead | null>;
  listLines(stocktakeId: number): Promise<StocktakeLine[]>;
  lookupG1Product(barcode: string): Promise<{ Barcode: string; Nazov: string; Surplus: number } | null>;
  upsertLineAndSyncG1(params: Count): Promise<StocktakeLine>;
  retryLine(stocktakeId: number, lineId: number): Promise<StocktakeLine>;
  submitStocktake(id: number): Promise<StocktakeHead>;
  deleteStocktake(id: number): Promise<boolean>;
}

type StoredLine = StocktakeLine & {
  Id: number;
  SyncTarget: string | null;
  SyncOperationId: string | null;
  SyncWarningAt: number | null;
};

const lineFields = 'Id, StocktakeId, Barcode, Nazov, SystemQty, CountedQty, Variance, WarningAt, Notes, SyncStatus, SyncError, SyncUpdatedAt, SyncOperationId, SyncTarget, SyncWarningAt';
const headFields = 'Id, Name, CountDate, CreatedBy, Status, SyncedToG1';
const qty = (value: number) => Math.fround(value);

function iso(value: unknown): string | null {
  return value == null ? null : value instanceof Date ? value.toISOString() : String(value);
}

function normalizeHead(row: any): StocktakeHead {
  return {
    Id: Number(row.Id),
    Name: String(row.Name ?? ''),
    CountDate: iso(row.CountDate) ?? '',
    CreatedBy: String(row.CreatedBy ?? ''),
    Status: row.Status === 'submitted' ? 'submitted' : 'open',
    SyncedToG1: iso(row.SyncedToG1),
  };
}

function normalizeLine(row: any, currentTarget?: string): StocktakeLine {
  const targetChanged = currentTarget !== undefined && Boolean(row.SyncTarget && row.SyncTarget !== currentTarget);
  return {
    Id: Number(row.Id),
    StocktakeId: Number(row.StocktakeId),
    Barcode: String(row.Barcode ?? '').trim(),
    Nazov: row.Nazov == null ? null : String(row.Nazov),
    SystemQty: Number(row.SystemQty ?? 0),
    CountedQty: Number(row.CountedQty ?? 0),
    Variance: Number(row.Variance ?? 0),
    WarningAt: row.WarningAt == null ? null : Number(row.WarningAt),
    Notes: row.Notes == null ? null : String(row.Notes),
    SyncStatus: targetChanged ? 'unverified' : row.SyncStatus ?? 'unverified',
    SyncError: targetChanged ? 'target_changed' : row.SyncError ?? null,
    SyncUpdatedAt: iso(row.SyncUpdatedAt),
  };
}

function requireOpen(head: StocktakeHead, action: 'submit' | 'write') {
  if (head.Status !== 'open') {
    throw validationError(action === 'submit' ? '盘点单已提交' : '盘点单已提交，不可再录行');
  }
}

function requireSubmittable(lines: number, unsynced: number) {
  if (!lines) throw validationError('盘点单没有任何行，无法提交');
  if (unsynced) throw conflictError('仍有未同步的盘点明细，无法提交');
}

function inventoryTarget() {
  const { cfg } = getEffectiveMssqlConfig('sklad');
  const table = getInventoryTable();
  return createHash('sha256').update(JSON.stringify([cfg.server, cfg.port, cfg.database, table])).digest('hex');
}

function findLineError() {
  return notFoundError('盘点明细不存在');
}

type SyncOutcome = { status: 'pending' | 'failed' | 'synced'; error: StocktakeSyncError | null };
const synced: SyncOutcome = { status: 'synced', error: null };

async function inventorySync(line: StoredLine, apply: boolean): Promise<SyncOutcome> {
  const unmet = (error: StocktakeSyncError): SyncOutcome => ({ status: apply ? 'failed' : 'pending', error });
  if (line.CountedQty == null || !Number.isFinite(Number(line.CountedQty)) || Number(line.CountedQty) < 0) {
    return unmet('recount_required');
  }
  let tx: sql.Transaction | undefined;
  let committing = false;
  try {
    tx = new sql.Transaction(await getMssqlPool('sklad', { bypassCooldown: true }));
    await tx.begin();
    const table = getInventoryTable();
    const inventoryRows = () =>
      tx!.request().input('barcode', sql.VarChar(13), line.Barcode.trim()).query<{ Surplus: number | null; WarningAt: number | null }>(`
        SELECT TOP (2) Surplus, WarningAt FROM ${table} WITH (UPDLOCK, HOLDLOCK)
        WHERE TRIM(Barcode) = @barcode
      `);
    const rows = (await inventoryRows()).recordset;
    if (rows.length !== 1) {
      await tx.rollback();
      return unmet(rows.length ? 'duplicate_barcode' : 'product_missing');
    }

    const verify = (row: typeof rows[number]) =>
      row?.Surplus != null && qty(row.Surplus) === qty(line.CountedQty) &&
      (line.SyncWarningAt == null || row.WarningAt === line.SyncWarningAt);
    if (!verify(rows[0])) {
      if (!apply || qty(rows[0].Surplus ?? 0) !== qty(line.SystemQty)) {
        await tx.rollback();
        return { status: 'pending', error: 'recount_required' };
      }
      const request = tx.request()
        .input('barcode', sql.VarChar(13), line.Barcode.trim())
        .input('quantity', sql.Real, line.CountedQty);
      const setWarning = line.SyncWarningAt == null ? '' : ', WarningAt = @warning';
      if (setWarning) request.input('warning', sql.SmallInt, line.SyncWarningAt);
      await request.query(`
        UPDATE ${table} SET Surplus = @quantity${setWarning}
        WHERE TRIM(Barcode) = @barcode
      `);
      const updated = (await inventoryRows()).recordset;
      if (updated.length !== 1 || !verify(updated[0])) {
        await tx.rollback();
        return unmet('inventory_write');
      }
    }
    committing = true;
    await tx.commit();
    return synced;
  } catch (error) {
    await tx?.rollback().catch(() => undefined);
    console.warn('[Stocktake] Inventory request failed', { code: (error as {code?: unknown})?.code });
    return committing ? { status: 'pending', error: 'verification_required' } : unmet('inventory_unavailable');
  }
}

export class MssqlStocktakeRepository implements StocktakeRepository {
  async createStocktake(name: string, createdBy: string): Promise<StocktakeHead> {
    const pool = await getMssqlPool('saledata');
    const res = await pool.request()
      .input('Name', sql.NVarChar(200), name)
      .input('CreatedBy', sql.NVarChar(100), createdBy)
      .input('CountDate', sql.DateTime2, new Date())
      .query(`
        INSERT INTO dbo.Stocktake (Name, CountDate, CreatedBy, Status, SyncedToG1)
        OUTPUT INSERTED.Id, INSERTED.Name, INSERTED.CountDate, INSERTED.CreatedBy, INSERTED.Status, INSERTED.SyncedToG1
        VALUES (@Name, @CountDate, @CreatedBy, N'open', NULL)
      `);
    return normalizeHead(res.recordset[0]);
  }

  async listStocktakes(): Promise<StocktakeListRow[]> {
    const pool = await getMssqlPool('saledata');
    const res = await pool.request().query(`
      SELECT s.Id, s.Name, s.CountDate, s.CreatedBy, s.Status, s.SyncedToG1,
        COUNT(l.Id) AS LineCount,
        SUM(CASE WHEN ABS(COALESCE(l.Variance, 0)) > 0.0001 THEN 1 ELSE 0 END) AS DiffCount
      FROM dbo.Stocktake s
      LEFT JOIN dbo.StocktakeLine l ON l.StocktakeId = s.Id
      GROUP BY s.Id, s.Name, s.CountDate, s.CreatedBy, s.Status, s.SyncedToG1
      ORDER BY s.Id DESC
    `);
    return res.recordset.map(row => ({
      ...normalizeHead(row), LineCount: Number(row.LineCount ?? 0), DiffCount: Number(row.DiffCount ?? 0),
    }));
  }

  async getStocktakeById(id: number): Promise<StocktakeHead | null> {
    const pool = await getMssqlPool('saledata');
    const res = await pool.request().input('id', sql.Int, id)
      .query(`SELECT ${headFields} FROM dbo.Stocktake WHERE Id = @id`);
    return res.recordset.length ? normalizeHead(res.recordset[0]) : null;
  }

  async listLines(stocktakeId: number): Promise<StocktakeLine[]> {
    const target = inventoryTarget();
    const pool = await getMssqlPool('saledata');
    const res = await pool.request().input('id', sql.Int, stocktakeId)
      .query(`SELECT ${lineFields} FROM dbo.StocktakeLine WHERE StocktakeId = @id ORDER BY Id DESC`);
    return res.recordset.map(row => normalizeLine(row, target));
  }

  async lookupG1Product(barcode: string): Promise<{ Barcode: string; Nazov: string; Surplus: number } | null> {
    const pool = await getMssqlPool('sklad');
    const res = await pool.request().input('barcode', sql.VarChar(13), barcode.trim()).query(`
      SELECT TOP (1) Barcode, Nazov, Surplus FROM ${getInventoryTable()} WHERE TRIM(Barcode) = @barcode
    `);
    const row = res.recordset[0];
    return row ? { Barcode: String(row.Barcode ?? '').trim(), Nazov: String(row.Nazov ?? ''), Surplus: Number(row.Surplus ?? 0) || 0 } : null;
  }

  // Every mutation takes the same header lock before touching lines or checking submission.
  private async withHead<T>(
    id: number, work: (tx: sql.Transaction, head: StocktakeHead | null) => Promise<T>,
  ): Promise<T> {
    const tx = new sql.Transaction(await getMssqlPool('saledata'));
    await tx.begin();
    try {
      const res = await tx.request().input('id', sql.Int, id)
        .query(`SELECT ${headFields} FROM dbo.Stocktake WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id`);
      const value = await work(tx, res.recordset.length ? normalizeHead(res.recordset[0]) : null);
      await tx.commit();
      return value;
    } catch (error) {
      await tx.rollback().catch(() => undefined);
      throw error;
    }
  }

  private async readLine(tx: sql.Transaction, stocktakeId: number, lineId: number): Promise<StoredLine> {
    const res = await tx.request().input('id', sql.Int, stocktakeId).input('lineId', sql.Int, lineId)
      .query<StoredLine>(`SELECT ${lineFields} FROM dbo.StocktakeLine WHERE StocktakeId = @id AND Id = @lineId`);
    if (!res.recordset.length) throw findLineError();
    return res.recordset[0];
  }

  async upsertLineAndSyncG1(params: Count): Promise<StocktakeLine> {
    const id = params.stocktakeId;
    const target = inventoryTarget();
    const operationId = randomUUID();
    const warning = params.hasWarningAt ? params.warningAt : null;
    const saved = await this.withHead(id, async (tx, head) => {
      if (!head) throw notFoundError(`盘点单 ${id} 不存在`);
      requireOpen(head, 'write');
      const matches = (await tx.request().input('id', sql.Int, id).input('barcode', sql.VarChar(13), params.barcode)
        .query<StoredLine>(`SELECT ${lineFields} FROM dbo.StocktakeLine WHERE StocktakeId = @id AND TRIM(Barcode) = @barcode ORDER BY Id`)).recordset;
      const existing = matches[0];
      if (matches.length === 1 && existing?.SyncOperationId && existing.SyncTarget === target && existing.SyncStatus !== 'synced' &&
        existing.SyncError !== 'recount_required' &&
        existing.CountedQty != null && qty(existing.CountedQty) === qty(params.countedQty) &&
        existing.SyncWarningAt === warning && existing.Notes === params.notes) {
        return { lineId: existing.Id, operationId: null };
      }

      const req = tx.request()
        .input('id', sql.Int, id)
        .input('barcode', sql.VarChar(13), params.barcode)
        .input('nazov', sql.NVarChar(510), params.nazov)
        .input('system', sql.Real, params.systemQty)
        .input('counted', sql.Real, params.countedQty)
        .input('variance', sql.Real, params.variance)
        .input('warning', sql.Real, warning)
        .input('notes', sql.NVarChar(1000), params.notes)
        .input('operation', sql.UniqueIdentifier, operationId)
        .input('target', sql.VarChar(64), target);
      const written = await req.query<{ Id: number }>(existing ? `
        UPDATE dbo.StocktakeLine SET Nazov = @nazov, SystemQty = @system, CountedQty = @counted,
          Variance = @variance, WarningAt = COALESCE(@warning, WarningAt), Notes = @notes,
          SyncStatus = 'pending', SyncError = NULL, SyncUpdatedAt = SYSUTCDATETIME(),
          SyncOperationId = @operation, SyncTarget = @target, SyncWarningAt = @warning
        OUTPUT INSERTED.Id WHERE StocktakeId = @id AND TRIM(Barcode) = @barcode
      ` : `
        INSERT dbo.StocktakeLine (StocktakeId, Barcode, Nazov, SystemQty, CountedQty, Variance, WarningAt, Notes,
          SyncStatus, SyncUpdatedAt, SyncOperationId, SyncTarget, SyncWarningAt)
        OUTPUT INSERTED.Id
        VALUES (@id, @barcode, @nazov, @system, @counted, @variance, @warning, @notes,
          'pending', SYSUTCDATETIME(), @operation, @target, @warning)
      `);
      return { lineId: existing?.Id ?? written.recordset[0].Id, operationId };
    });
    if (!saved.operationId) return this.retryLine(id, saved.lineId);
    return this.finishSync(id, saved.lineId, saved.operationId);
  }

  async retryLine(stocktakeId: number, lineId: number): Promise<StocktakeLine> {
    // Persist the attempt before sending a write. If the process stops mid-write,
    // a later request can verify the count but cannot automatically replay it.
    const operation = await this.withHead(stocktakeId, async (tx, head) => {
      if (!head) throw notFoundError(`盘点单 ${stocktakeId} 不存在`);
      requireOpen(head, 'write');
      const line = await this.readLine(tx, stocktakeId, lineId);
      if (line.SyncStatus !== 'failed' || line.SyncTarget !== inventoryTarget()) return null;

      const operationId = randomUUID();
      await tx.request().input('id', sql.Int, lineId).input('stocktakeId', sql.Int, stocktakeId)
        .input('previous', sql.UniqueIdentifier, line.SyncOperationId).input('operation', sql.UniqueIdentifier, operationId).query(`
        UPDATE dbo.StocktakeLine
        SET SyncStatus = 'pending', SyncOperationId = @operation, SyncError = NULL, SyncUpdatedAt = SYSUTCDATETIME()
        WHERE StocktakeId = @stocktakeId AND (Id = @id OR SyncOperationId = @previous)
      `);
      return operationId;
    });
    return this.finishSync(stocktakeId, lineId, operation);
  }

  private async finishSync(stocktakeId: number, lineId: number, operation: string | null): Promise<StocktakeLine> {
    try {
      return await this.withHead(stocktakeId, async (tx, head) => {
        if (!head) throw notFoundError(`盘点单 ${stocktakeId} 不存在`);
        const target = inventoryTarget();
        const line = await this.readLine(tx, stocktakeId, lineId);
        // A newer count superseded the caller's saved payload.
        if (operation && line.SyncOperationId?.toLowerCase() !== operation.toLowerCase()) {
          throw conflictError('盘点明细已被更新，请重新读取');
        }
        if (head.Status !== 'open' || line.SyncStatus === 'synced' || (line.SyncTarget && line.SyncTarget !== target)) {
          return normalizeLine(line, target);
        }
        const attempt = line.SyncOperationId ? line : { ...line, SyncWarningAt: line.WarningAt };
        const outcome = await inventorySync(attempt, Boolean(operation));
        await tx.request().input('id', sql.Int, lineId).input('stocktakeId', sql.Int, stocktakeId)
          .input('operation', sql.UniqueIdentifier, line.SyncOperationId).input('target', sql.VarChar(64), target)
          .input('status', sql.VarChar(12), outcome.status).input('error', sql.VarChar(30), outcome.error)
          .query(`UPDATE dbo.StocktakeLine SET SyncStatus = @status, SyncError = @error,
            SyncTarget = @target, SyncUpdatedAt = SYSUTCDATETIME()
            WHERE StocktakeId = @stocktakeId AND (Id = @id OR SyncOperationId = @operation)`);
        return normalizeLine(await this.readLine(tx, stocktakeId, lineId), target);
      });
    } catch (error) {
      const status = (error as {httpStatus?: number})?.httpStatus;
      if (status === 404 || status === 409) throw error;
      throw serverError('盘点明细已保存，但暂时无法确认库存同步结果。请重新读取明细后重试。');
    }
  }

  async submitStocktake(id: number): Promise<StocktakeHead> {
    return this.withHead(id, async (tx, head) => {
      if (!head) throw notFoundError(`盘点单 ${id} 不存在`);
      requireOpen(head, 'submit');
      const res = await tx.request().input('id', sql.Int, id).input('target', sql.VarChar(64), inventoryTarget())
        .query<{ Lines: number; Unsynced: number }>(`
          SELECT COUNT(*) AS Lines,
            SUM(CASE WHEN SyncStatus = 'synced' AND SyncTarget = @target THEN 0 ELSE 1 END) AS Unsynced
          FROM dbo.StocktakeLine WITH (UPDLOCK, HOLDLOCK) WHERE StocktakeId = @id
        `);
      requireSubmittable(res.recordset[0].Lines, res.recordset[0].Unsynced);
      const updated = await tx.request().input('id', sql.Int, id).query(`
        UPDATE dbo.Stocktake SET Status = N'submitted', SyncedToG1 = SYSUTCDATETIME()
        OUTPUT INSERTED.Id, INSERTED.Name, INSERTED.CountDate, INSERTED.CreatedBy, INSERTED.Status, INSERTED.SyncedToG1
        WHERE Id = @id
      `);
      return normalizeHead(updated.recordset[0]);
    });
  }

  async deleteStocktake(id: number): Promise<boolean> {
    return this.withHead(id, async (tx, head) => {
      if (!head) return false;
      await tx.request().input('id', sql.Int, id).query('DELETE FROM dbo.StocktakeLine WHERE StocktakeId = @id');
      await tx.request().input('id', sql.Int, id).query('DELETE FROM dbo.Stocktake WHERE Id = @id');
      return true;
    });
  }
}

export class SqliteStocktakeRepository implements StocktakeRepository {
  constructor(private sandbox: SqliteSandbox) {}

  private get db() { return this.sandbox.db; }

  private withWrite<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private readHead(id: number) {
    const row = this.db.prepare('SELECT * FROM Stocktake WHERE Id = ?').get(id);
    return row ? normalizeHead(row) : null;
  }

  private openHead(id: number, action: 'submit' | 'write') {
    const head = this.readHead(id);
    if (!head) throw notFoundError(`盘点单 ${id} 不存在`);
    requireOpen(head, action);
  }

  async createStocktake(name: string, createdBy: string): Promise<StocktakeHead> {
    const res = this.db.prepare("INSERT INTO Stocktake (Name, CountDate, CreatedBy, Status) VALUES (?, ?, ?, 'open')")
      .run(name, new Date().toISOString(), createdBy);
    return this.readHead(Number(res.lastInsertRowid))!;
  }

  async listStocktakes(): Promise<StocktakeListRow[]> {
    const rows = this.db.prepare(`
      SELECT s.*, COUNT(l.Id) AS LineCount,
        COALESCE(SUM(CASE WHEN ABS(COALESCE(l.Variance, 0)) > 0.0001 THEN 1 ELSE 0 END), 0) AS DiffCount
      FROM Stocktake s LEFT JOIN StocktakeLine l ON l.StocktakeId = s.Id
      GROUP BY s.Id ORDER BY s.Id DESC
    `).all();
    return rows.map(row => ({ ...normalizeHead(row), LineCount: Number(row.LineCount), DiffCount: Number(row.DiffCount) }));
  }

  async getStocktakeById(id: number): Promise<StocktakeHead | null> {
    return this.readHead(id);
  }

  async listLines(stocktakeId: number): Promise<StocktakeLine[]> {
    return this.db.prepare('SELECT * FROM StocktakeLine WHERE StocktakeId = ? ORDER BY Id DESC')
      .all(stocktakeId).map(row => normalizeLine(row));
  }

  async lookupG1Product(barcode: string): Promise<{ Barcode: string; Nazov: string; Surplus: number } | null> {
    const row = this.db.prepare('SELECT Barcode, Nazov, Surplus FROM g1 WHERE TRIM(Barcode) = ? LIMIT 1').get(barcode.trim());
    return row ? { Barcode: String(row.Barcode ?? '').trim(), Nazov: String(row.Nazov ?? ''), Surplus: Number(row.Surplus ?? 0) || 0 } : null;
  }

  private syncLine(lineId: number, apply: boolean) {
    const line = this.db.prepare('SELECT * FROM StocktakeLine WHERE Id = ?').get(lineId)!;
    const warning = line.SyncOperationId ? line.SyncWarningAt : line.WarningAt;
    const count = line.CountedQty;
    const error = (reason: StocktakeSyncError): SyncOutcome => ({status: apply ? 'failed' : 'pending', error: reason});
    const sync = (): SyncOutcome => {
      if (count == null || !Number.isFinite(Number(count)) || Number(count) < 0) return error('recount_required');
      const rows = () => this.db.prepare('SELECT Surplus, WarningAt FROM g1 WHERE TRIM(Barcode) = ? LIMIT 2').all(String(line.Barcode).trim());
      const matches = (row: ReturnType<typeof rows>[number]) => row?.Surplus != null && Number(row.Surplus) === Number(count)
        && (warning == null || Number(row.WarningAt) === Number(warning));
      const before = rows();
      if (before.length !== 1) return error(before.length ? 'duplicate_barcode' : 'product_missing');
      if (matches(before[0])) return synced;
      if (!apply || Number(before[0].Surplus ?? 0) !== Number(line.SystemQty)) {
        return { status: 'pending', error: 'recount_required' };
      }
      this.db.exec('SAVEPOINT inventory_sync');
      try {
        const barcode = String(line.Barcode).trim();
        if (warning == null) this.db.prepare('UPDATE g1 SET Surplus = ? WHERE TRIM(Barcode) = ?').run(count, barcode);
        else this.db.prepare('UPDATE g1 SET Surplus = ?, WarningAt = ? WHERE TRIM(Barcode) = ?').run(count, warning, barcode);
        if (!matches(rows()[0])) throw new Error('Unconfirmed inventory write');
        this.db.exec('RELEASE inventory_sync');
        return synced;
      } catch {
        this.db.exec('ROLLBACK TO inventory_sync; RELEASE inventory_sync');
        return error('inventory_write');
      }
    };
    const outcome = sync();
    this.db.prepare(`UPDATE StocktakeLine SET SyncStatus = ?, SyncError = ?, SyncUpdatedAt = ?
      WHERE StocktakeId = ? AND (Id = ? OR SyncOperationId = ?)`)
      .run(outcome.status, outcome.error, new Date().toISOString(), line.StocktakeId, lineId, line.SyncOperationId);
    return normalizeLine(this.db.prepare('SELECT * FROM StocktakeLine WHERE Id = ?').get(lineId));
  }

  async upsertLineAndSyncG1(params: Count): Promise<StocktakeLine> {
    return this.withWrite(() => {
      this.openHead(params.stocktakeId, 'write');
      const existing = this.db.prepare('SELECT Id FROM StocktakeLine WHERE StocktakeId = ? AND TRIM(Barcode) = ? ORDER BY Id LIMIT 1')
        .get(params.stocktakeId, params.barcode);
      const warning = params.hasWarningAt ? params.warningAt : null;
      const values = [params.nazov, params.systemQty, params.countedQty, params.variance, warning, params.notes, randomUUID(), warning] as const;
      let id: number;
      if (existing) {
        id = Number(existing.Id);
        this.db.prepare(`UPDATE StocktakeLine SET Nazov = ?, SystemQty = ?, CountedQty = ?, Variance = ?,
          WarningAt = COALESCE(?, WarningAt), Notes = ?, SyncOperationId = ?, SyncWarningAt = ?, SyncStatus = 'pending'
          WHERE StocktakeId = ? AND TRIM(Barcode) = ?`)
          .run(...values, params.stocktakeId, params.barcode);
      } else {
        const res = this.db.prepare(`INSERT INTO StocktakeLine (Nazov, SystemQty, CountedQty, Variance, WarningAt, Notes,
          SyncOperationId, SyncWarningAt, StocktakeId, Barcode, SyncStatus) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`)
          .run(...values, params.stocktakeId, params.barcode);
        id = Number(res.lastInsertRowid);
      }
      return this.syncLine(id, true);
    });
  }

  async retryLine(stocktakeId: number, lineId: number): Promise<StocktakeLine> {
    return this.withWrite(() => {
      this.openHead(stocktakeId, 'write');
      const line = this.db.prepare('SELECT * FROM StocktakeLine WHERE StocktakeId = ? AND Id = ?').get(stocktakeId, lineId);
      if (!line) throw findLineError();
      if (line.SyncStatus === 'synced') return normalizeLine(line);
      return this.syncLine(lineId, line.SyncStatus === 'failed');
    });
  }

  async submitStocktake(id: number): Promise<StocktakeHead> {
    return this.withWrite(() => {
      this.openHead(id, 'submit');
      const counts = this.db.prepare(`SELECT COUNT(*) AS lines,
        SUM(CASE WHEN SyncStatus = 'synced' THEN 0 ELSE 1 END) AS unsynced
        FROM StocktakeLine WHERE StocktakeId = ?`).get(id)!;
      requireSubmittable(Number(counts.lines), Number(counts.unsynced));
      this.db.prepare("UPDATE Stocktake SET Status = 'submitted', SyncedToG1 = ? WHERE Id = ?").run(new Date().toISOString(), id);
      return this.readHead(id)!;
    });
  }

  async deleteStocktake(id: number): Promise<boolean> {
    return this.withWrite(() => {
      this.db.prepare('DELETE FROM StocktakeLine WHERE StocktakeId = ?').run(id);
      return this.db.prepare('DELETE FROM Stocktake WHERE Id = ?').run(id).changes > 0;
    });
  }
}
