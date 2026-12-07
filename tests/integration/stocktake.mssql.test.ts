import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sql from 'mssql';
import { hostedConnection, hostedSecret } from '../../src/core/db/hostedSql';
import { closeAllMssqlPools, runWithStoreContext } from '../../src/core/db/pool';
import { MssqlStocktakeRepository } from '../../src/modules/stocktake/repository';

test('SQL Server tracks stocktake results and prevents submission while inventory is unsynced', {
  skip: process.env.OP_STOCKTAKE_SQL_TEST !== '1',
}, async () => {
  const suffix = randomBytes(6).toString('hex');
  const saleDb = `op_stocktake_test_sale_${suffix}`;
  const stockDb = `op_stocktake_test_stock_${suffix}`;
  const username = process.env.OP_SQL_ADMIN_USER || 'sa';
  const password = hostedSecret('OP_SQL_ADMIN_PASSWORD');
  const config = hostedConnection('master', username, password);
  assert.ok(['127.0.0.1', 'localhost'].includes(config.server));
  const port = config.port ?? 1433;
  const previousAllowlist = process.env.IMS_SQL_ALLOWED_ENDPOINTS;
  process.env.IMS_SQL_ALLOWED_ENDPOINTS = `${config.server}:${port}`;

  const master = await new sql.ConnectionPool(config).connect();
  let sale: sql.ConnectionPool | undefined;
  let stock: sql.ConnectionPool | undefined;
  const pools: sql.ConnectionPool[] = [];
  const barcode = '1000000000001';
  const fixture = (stocktakeId: number, systemQty: number, countedQty: number) => ({
    stocktakeId, barcode, nazov: 'Fixture', systemQty, countedQty, variance: countedQty - systemQty,
    warningAt: 3, hasWarningAt: true, notes: null,
  });
  const readStock = async () => (await stock!.request().query('SELECT Surplus FROM dbo.g1')).recordset[0].Surplus;
  const removeTrigger = () => stock!.request().query('DROP TRIGGER dbo.FailStocktake');
  try {
    await master.request().query(`CREATE DATABASE [${saleDb}]`);
    await master.request().query(`CREATE DATABASE [${stockDb}]`);
    sale = await new sql.ConnectionPool({ ...config, database: saleDb }).connect();
    pools.push(sale);
    stock = await new sql.ConnectionPool({ ...config, database: stockDb }).connect();
    pools.push(stock);

    const schema = readFileSync(new URL('../../migrations/001_saledata_tables.sql', import.meta.url), 'utf8');
    for (const batch of schema.split(/^GO\s*$/m).map(chunk => chunk.trim()).filter(Boolean)) {
      await sale.request().batch(batch);
    }
    const migration = readFileSync(new URL('../../migrations/013_saledata_stocktake_sync.sql', import.meta.url), 'utf8');
    await sale.request().batch(migration);
    await sale.request().batch(migration);
    await stock.request().batch(`
      CREATE TABLE dbo.g1 (Barcode varchar(13) PRIMARY KEY, Nazov nvarchar(510), Surplus real, WarningAt smallint);
      INSERT dbo.g1 VALUES ('${barcode}', N'Fixture', 50, 1)
    `);
    const scope = {
      getDbOverride: (target: 'sklad' | 'saledata') => ({
        target, server: config.server, port, username, password, database_name: target === 'sklad' ? stockDb : saleDb,
        encrypt: true, trust_server_certificate: true, updated_at: new Date().toISOString(),
      }),
    };
    await runWithStoreContext(99999, async () => {
      const repo = new MssqlStocktakeRepository();
      const session = await repo.createStocktake('Stocktake regression', 'test');
      const id = session.Id;
      await stock!.request().batch(`
        CREATE TRIGGER dbo.FailStocktake ON dbo.g1 INSTEAD OF UPDATE AS
        THROW 51000, 'Fixture rejects stock changes', 1;
      `);
      const failed = await repo.upsertLineAndSyncG1(fixture(id, 50, 12));
      assert.equal(failed.SyncStatus, 'failed');
      assert.equal((await repo.listLines(id))[0].CountedQty, 12);
      assert.equal(await readStock(), 50);
      await assert.rejects(repo.submitStocktake(id), (e: any) => e.httpStatus === 409);
      await removeTrigger();
      const results = await Promise.all([
        repo.retryLine(id, failed.Id), repo.retryLine(id, failed.Id),
      ]);
      assert.ok(results.some(result => result.SyncStatus === 'synced'));
      assert.equal(await readStock(), 12);
      assert.equal((await repo.submitStocktake(id)).Status, 'submitted');
      await assert.rejects(repo.retryLine(id, failed.Id), (e: any) => e.httpStatus === 422);

      const current = await repo.createStocktake('Historical stocktake regression', 'test');
      const row = (await sale!.request().input('id', sql.Int, current.Id)
        .query(`INSERT dbo.StocktakeLine (StocktakeId, Barcode, CountedQty)
          OUTPUT INSERTED.Id VALUES (@id, '${barcode}', 10)`)).recordset[0];
      assert.equal((await repo.listLines(current.Id))[0].SyncStatus, 'unverified');
      assert.equal((await repo.retryLine(current.Id, row.Id)).SyncError, 'recount_required');
      assert.equal(await readStock(), 12);
      await assert.rejects(repo.submitStocktake(current.Id), (e: any) => e.httpStatus === 409);

      const verified = await repo.upsertLineAndSyncG1(fixture(current.Id, 12, 12));
      assert.equal(verified.SyncStatus, 'synced');
      assert.equal(await readStock(), 12);
      const closing = await Promise.allSettled([
        repo.submitStocktake(current.Id), repo.upsertLineAndSyncG1(fixture(current.Id, 12, 13)),
      ]);
      assert.equal(closing[0].status, 'fulfilled');
      assert.equal(closing[1].status, 'rejected');
      assert.equal((await repo.getStocktakeById(current.Id))?.Status, 'submitted');
      assert.equal(await readStock(), 12);
    }, scope);
  } finally {
    await closeAllMssqlPools();
    await Promise.allSettled(pools.map(pool => pool.close()));
    for (const name of [stockDb, saleDb]) {
      await master.request().batch(`IF DB_ID(N'${name}') IS NOT NULL DROP DATABASE [${name}];`);
    }
    await master.close();
    if (previousAllowlist === undefined) delete process.env.IMS_SQL_ALLOWED_ENDPOINTS;
    else process.env.IMS_SQL_ALLOWED_ENDPOINTS = previousAllowlist;
  }
});
