import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import sql from 'mssql';
import * as XLSX from 'xlsx';
import type { UserRole } from '../../src/core/auth/permissions';
import { closeHostedPools, getHostedStorePool, isHostedSqlEnabled } from '../../src/core/db/hostedSql';
import type { IdentityStore } from '../../src/core/db/identityStore';
import type { StoreRecord, UserSessionInfo } from '../../src/core/db/metaStore';
import { mountImsRoutes } from '../../src/imsApp';
import { serverError } from '../../src/core/http/envelope';
import { receivingPayloadForRole } from '../../src/modules/receiving/visibility';
import { commitReceivingArrival, confirmPendingReceivingOrder, recordReceivingStoreFailure, setReceivingOrderDirectImport } from '../../src/modules/receiving/repository';
import type {
  ImportedLine, PendingReceivingOrder, ReceivingLineResult, ReceivingOrder, ReceivingPriceQuote,
} from '../../src/modules/receiving/types';

const testStoreIds = process.env.OP_SQL_TEST_STORE_IDS;

test('hosted receiving uses per-store SQL and atomically saves imported and scanned lines', {
  skip: !testStoreIds,
}, async (t) => {
  assert.ok(isHostedSqlEnabled());
  assert.equal(testStoreIds, '900001,900002', 'use the two dedicated test databases');
  const [a, b] = testStoreIds.split(',').map(Number);
  const now = new Date().toISOString();

  function store(id: number): StoreRecord {
    return { id, storeCode: String(id), storeName: 'SQL test store', createdAt: now, updatedAt: now };
  }

  function session(storeId: number | null, receiving = true, role: UserRole = 'staff'): UserSessionInfo {
    return {
      activeStore: storeId ? store(storeId) : null,
      availableStores: [store(a), store(b)],
      expiresAt: now,
      passwordVerifiedAt: now,
      user: {
        id: 1, username: 'sandbox', displayName: 'SQL test user', role,
        permissions: receiving ? ['receiving'] : ['stocktake'], isActive: true,
        allStores: false, assignedStoreIds: [a, b], createdAt: now, updatedAt: now,
      },
    };
  }

  const sessions = new Map([
    ['store-a', session(a)],
    ['store-b', session(b)],
    ['director-a', session(a, true, 'director')],
    ['director-b', session(b, true, 'director')],
    ['manager', session(a, true, 'manager')],
    ['admin', session(a, false, 'admin')],
    ['director-without-receiving', session(a, false, 'director')],
    ['stocktake-only', session(a, false)],
    ['no-store', session(null)],
  ]);
  const identity = {
    verifyUserSessionToken: (token: string) => sessions.get(token) ?? null,
    getDbOverride: () => null,
  } as unknown as IdentityStore;

  const app = express();
  app.use(express.json());
  mountImsRoutes(app, { identityStore: identity, dbMode: 'mssql' });
  const [firstPool, secondPool] = await Promise.all([getHostedStorePool(a), getHostedStorePool(b)]);
  const server = app.listen(0, '127.0.0.1');
  const newOrderId = randomUUID();
  const anotherOrderId = randomUUID();
  const operations = [newOrderId, anotherOrderId];
  const operationId = () => {
    const id = randomUUID();
    operations.push(id);
    return id;
  };
  t.after(async () => {
    try {
      for (const [pool, orderId] of [[firstPool, newOrderId], [secondPool, anotherOrderId]] as const) {
        await pool.request().input('orderId', sql.UniqueIdentifier, orderId)
          .input('operationIds', sql.NVarChar(sql.MAX), JSON.stringify(operations))
          .query(`
            DELETE dbo.ReceivingPending WHERE Id IN (SELECT CONVERT(uniqueidentifier, value) FROM OPENJSON(@operationIds));
            DELETE dbo.ReceivingOrder WHERE Id = @orderId OR Id IN (
              SELECT CONVERT(uniqueidentifier, value) FROM OPENJSON(@operationIds)
            );
            DELETE dbo.ReceivingOperation WHERE Id IN (SELECT CONVERT(uniqueidentifier, value) FROM OPENJSON(@operationIds));
          `);
      }
    } finally {
      await closeHostedPools();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => err ? reject(err) : resolve());
      });
    }
  });
  if (!server.listening) await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  async function request<T>(path: string, token = 'store-a', storeId = a, method = 'GET', body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}/api/receiving${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'X-Store-Id': String(storeId), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json()).data as T };
  }

  assert.equal((await request('/orders', 'invalid')).status, 401);
  assert.equal((await request('/orders', 'no-store')).status, 403);
  assert.equal((await request('/orders', 'stocktake-only')).status, 403);
  assert.equal((await request('/orders', 'store-a', b)).status, 409);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, []);

  const item: ImportedLine = {
    seq: 1, name: '测试品', chineseName: '雪糕', barcode: '000100', expectedQty: 4, itemNo: 'SKU1',
    supplier: '供应商', unitPrice: 1.23456, discountPrice: 0, unitPrice2: 2, actualBilledPrice: 1.23456,
  };
  const orderInput = { operationId: newOrderId, mode: 'new_order', title: '测试进货', items: [item] };
  const created = await request<ReceivingOrder>('/orders/import', 'store-a', a, 'POST', orderInput);
  assert.equal(created.status, 201);
  assert.equal(created.data.items[0].barcode, '000100');
  assert.equal(created.data.items[0].unitPrice, 1.23456);
  assert.equal(created.data.items[0].previousStorePrice, null);
  assert.equal(created.data.items[0].chineseName, '雪糕');
  assert.equal(Object.hasOwn(created.data.items[0], 'unitPrice2'), false);
  for (const token of ['director-a', 'manager']) {
    const orders = (await request<ReceivingOrder[]>('/orders', token)).data;
    assert.equal(orders[0].items[0].unitPrice2, item.unitPrice2);
  }
  for (const [format, column] of [['pos', 'I'], ['audit', 'L']] as const) {
    for (const path of [`/orders/export/${format}`, `/orders/${created.data.id}/export/${format}`]) {
      for (const [token, expected] of [['store-a', undefined], ['director-a', item.unitPrice2]] as const) {
        const response = await fetch(`http://127.0.0.1:${port}/api/receiving${path}`, {
          headers: { Authorization: `Bearer ${token}`, 'X-Store-Id': String(a) },
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const sheet = XLSX.read(await response.arrayBuffer()).Sheets.sheet1;
        assert.equal(sheet[column + '2']?.v, expected);
      }
    }
  }
  const repeated = await request<ReceivingOrder>('/orders/import', 'store-a', a, 'POST', orderInput);
  assert.equal(repeated.data.id, created.data.id);
  assert.equal(repeated.data.items.length, 1);

  const secondOrders = await request<ReceivingOrder[]>('/orders', 'store-b', b);
  assert.deepEqual(secondOrders.data, []);
  const secondCreated = await request<ReceivingOrder>('/orders/import', 'store-b', b, 'POST', {
    ...orderInput, operationId: anotherOrderId,
  });
  assert.equal(secondCreated.status, 201);
  await assert.rejects(firstPool.request().query(`SELECT TOP (1) Id FROM [op_store_${b}].dbo.ReceivingOrder`));

  const line = created.data.items[0];
  const path = `/lines/${line.id}`;
  assert.equal((await request(path, 'store-a', a, 'PATCH', {
    operationId: operationId(), changes: { unitPrice2: 99 }, version: line.version,
  })).status, 403);
  const scan = { delta: 1, scan: true, operationId: operationId() };
  assert.equal((await request(path, 'store-b', b, 'PATCH', scan)).status, 404);

  const firstScan = await request<ReceivingLineResult>(path, 'store-a', a, 'PATCH', scan);
  assert.equal(firstScan.status, 200);
  assert.ok(firstScan.data.item.lastScannedAt);
  assert.equal(firstScan.data.item.receivedQty, 1);
  assert.equal(Object.hasOwn(firstScan.data.item, 'unitPrice2'), false);
  const retried = await request<ReceivingLineResult>(path, 'store-a', a, 'PATCH', scan);
  assert.equal(retried.data.item.receivedQty, 1);

  const further = await Promise.all(Array.from({ length: 3 }, () => request<ReceivingLineResult>(
    path, 'store-a', a, 'PATCH', { ...scan, operationId: operationId() }
  )));
  assert.ok(further.every((result) => result.status === 200));
  assert.deepEqual(further.map((result) => result.data.item.receivedQty).sort(), [2, 3, 4]);

  const [completed] = (await request<ReceivingOrder[]>('/orders')).data;
  assert.equal(completed.items[0].receivedQty, 4);
  assert.ok(completed.completedAt);
  const stale = await request(path, 'store-a', a, 'PATCH', {
    operationId: operationId(), changes: { receivedQty: 2 }, version: line.version,
  });
  assert.equal(stale.status, 409);
  const edited = await request<ReceivingLineResult>(path, 'store-a', a, 'PATCH', {
    operationId: operationId(), changes: { receivedQty: 2, damagedQty: 1, notes: '包装破损' }, version: completed.items[0].version,
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.item.notes, '包装破损');
  assert.equal(edited.data.item.damagedQty, 1);
  assert.equal(edited.data.completedAt, undefined);
  assert.equal((await request(`/orders/${completed.id}`, 'director-a', a, 'DELETE', { version: completed.version })).status, 409);

  const append = await request<ReceivingOrder>('/orders/import', 'store-a', a, 'POST', {
    ...orderInput, operationId: operationId(), mode: 'append', orderId: completed.id,
    items: [{ ...item, barcode: '000200' }],
  });
  assert.equal(append.status, 201);
  assert.deepEqual(append.data.items.map((entry) => [entry.seq, entry.barcode, entry.receivedQty]),
    [[1, '000100', 2], [2, '000200', 0]]);
  const replacement = {
    ...orderInput, operationId: operationId(), mode: 'replace', orderId: completed.id, title: '更换的进货单',
    version: append.data.version,
  };
  for (const token of ['store-a', 'manager', 'admin', 'director-without-receiving', 'no-store']) {
    assert.equal((await request('/orders/import', token, a, 'POST', replacement)).status, 403, token);
  }
  assert.equal((await request('/orders/import', 'director-b', a, 'POST', replacement)).status, 409);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, [append.data]);
  assert.equal((await request('/orders/import', 'director-a', a, 'POST', {
    ...replacement, version: completed.version,
  })).status, 409);
  const replaced = await request<ReceivingOrder>('/orders/import', 'director-a', a, 'POST', replacement);
  assert.equal(replaced.status, 201);
  assert.equal(replaced.data.id, completed.id);
  assert.equal(replaced.data.title, replacement.title);
  assert.equal(replaced.data.items.length, 1);
  assert.equal(replaced.data.items[0].receivedQty, 0);
  const deletePath = `/orders/${completed.id}`;
  const deleteInput = { version: replaced.data.version };
  assert.equal((await request(deletePath, 'invalid', a, 'DELETE', deleteInput)).status, 401);
  for (const token of ['store-a', 'manager', 'admin', 'director-without-receiving', 'no-store']) {
    assert.equal((await request(deletePath, token, a, 'DELETE', deleteInput)).status, 403, token);
  }
  assert.equal((await request(deletePath, 'director-b', a, 'DELETE', deleteInput)).status, 409);
  assert.equal((await request(deletePath, 'director-b', b, 'DELETE', deleteInput)).status, 200);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, receivingPayloadForRole([replaced.data], false));
  assert.equal((await request(deletePath, 'director-a', a, 'DELETE', deleteInput)).status, 200);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, []);
  const lines = await firstPool.request().input('orderId', sql.UniqueIdentifier, completed.id)
    .query('SELECT COUNT(*) AS count FROM dbo.ReceivingLine WHERE OrderId = @orderId;');
  assert.equal(lines.recordset[0].count, 0);

  const [secondOrder] = (await request<ReceivingOrder[]>('/orders', 'store-b', b)).data;
  assert.equal(secondOrder.items[0].receivedQty, 0);

  const quickPath = `/lines/${secondOrder.items[0].id}`;
  const quickScan = () => request<ReceivingLineResult>(quickPath, 'store-b', b, 'PATCH', {
    operationId: operationId(), receiveExpected: true,
  });
  const shortage = (missingQty: number, version: number) =>
    request<ReceivingLineResult>(quickPath, 'store-b', b, 'PATCH', {
      operationId: operationId(), missingQty, version,
    });

  const received = await quickScan();
  assert.equal(received.status, 200);
  assert.equal(received.data.item.receivedQty, 4);
  assert.ok(received.data.item.lastScannedAt);
  assert.ok(received.data.completedAt);
  assert.deepEqual((await quickScan()).data, received.data);
  assert.equal((await shortage(5, received.data.item.version)).status, 422);

  const short = await shortage(1.25, received.data.item.version);
  assert.equal(short.status, 200);
  assert.equal(short.data.item.receivedQty, 2.75);
  assert.equal(short.data.completedAt, undefined);
  assert.equal((await shortage(0, received.data.item.version)).status, 409);
  assert.deepEqual((await quickScan()).data, short.data);

  const allMissing = await shortage(4, short.data.item.version);
  assert.equal(allMissing.status, 200);
  assert.equal(allMissing.data.item.receivedQty, 0);
  assert.deepEqual((await quickScan()).data, allMissing.data);

  const stagedInput = { ...orderInput, operationId: operationId() };
  const stage = await request<PendingReceivingOrder>('/pending', 'store-a', a, 'POST', stagedInput);
  assert.equal(stage.status, 201);
  assert.equal(stage.data.id, stagedInput.operationId);
  assert.equal(Object.hasOwn(stage.data.items[0], 'unitPrice2'), false);
  assert.equal((await request<PendingReceivingOrder[]>('/pending', 'director-a')).data[0].items[0].unitPrice2, item.unitPrice2);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, [stage.data]);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending', 'store-b', b)).data, []);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, []);
  assert.deepEqual((await request<PendingReceivingOrder>('/pending', 'store-a', a, 'POST', stagedInput)).data, stage.data);
  const confirmation = { operationId: operationId(), storePrices: [] };
  const confirmPath = `/pending/${stage.data.id}/confirm`;
  assert.equal((await request(confirmPath, 'store-b', b, 'POST', confirmation)).status, 404);
  assert.equal((await request(confirmPath, 'store-a', a, 'POST', {
    ...confirmation, storePrices: [{ line: 1, price: 4 }],
  })).status, 422);
  const confirmations = await Promise.all([0, 1].map(() => request<ReceivingOrder>(
    confirmPath, 'store-a', a, 'POST', confirmation
  )));
  assert.equal(confirmations[0].status, 200);
  assert.deepEqual(confirmations[1], confirmations[0]);
  const confirmed = confirmations[0].data;
  assert.equal(confirmed.items[0].unitPrice, item.unitPrice);
  assert.equal(Object.hasOwn(confirmed.items[0], 'unitPrice2'), false);
  assert.equal((await request<ReceivingOrder[]>('/orders', 'director-a')).data[0].items[0].unitPrice2, item.unitPrice2);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, []);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, [confirmed]);
  assert.equal((await request(confirmPath, 'store-a', a, 'POST', {
    ...confirmation, operationId: operationId(),
  })).status, 409);

  const validatedReplacement = {
    ...replacement, operationId: operationId(), orderId: confirmed.id, version: confirmed.version,
  };
  assert.equal((await request('/pending', 'store-a', a, 'POST', validatedReplacement)).status, 403);
  const pendingReplacement = await request<PendingReceivingOrder>('/pending', 'director-a', a, 'POST', validatedReplacement);
  assert.equal(pendingReplacement.status, 201);
  assert.equal(pendingReplacement.data.orderId, confirmed.id);
  const replacementConfirmation = { operationId: operationId(), storePrices: [] };
  const replacementConfirmPath = `/pending/${pendingReplacement.data.id}/confirm`;
  assert.equal((await request(replacementConfirmPath, 'store-a', a, 'POST', replacementConfirmation)).status, 403);
  const pendingAppend = await request<PendingReceivingOrder>('/pending', 'store-a', a, 'POST', {
    ...stagedInput, operationId: operationId(), orderId: confirmed.id, mode: 'append',
  });
  assert.equal(pendingAppend.status, 201);
  const appended = await request<ReceivingOrder>(`/pending/${pendingAppend.data.id}/confirm`, 'store-a', a, 'POST', {
    operationId: operationId(), storePrices: [],
  });
  assert.equal(appended.status, 200);
  assert.deepEqual(appended.data.items.map((entry) => entry.seq), [1, 2]);
  assert.equal((await request(replacementConfirmPath, 'director-a', a, 'POST', replacementConfirmation)).status, 409);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, receivingPayloadForRole([pendingReplacement.data], false));
  const pendingDelete = `/pending/${pendingReplacement.data.id}`;
  assert.equal((await request(pendingDelete, 'store-a', a, 'DELETE')).status, 403);
  assert.equal((await request(pendingDelete, 'director-a', a, 'DELETE')).status, 200);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, []);
  assert.deepEqual((await request<ReceivingOrder[]>('/orders')).data, [appended.data]);

  const missingPrice = await request<PendingReceivingOrder>('/pending', 'store-a', a, 'POST', {
    ...stagedInput, operationId: operationId(),
    items: [
      { ...item, unitPrice: null, actualBilledPrice: 0 },
      { ...item, unitPrice: null, discountPrice: 2, actualBilledPrice: 2 },
      { ...item, unitPrice: 0, actualBilledPrice: 0 },
    ],
  });
  assert.equal(missingPrice.status, 201);
  assert.deepEqual(missingPrice.data.items.map((entry) => entry.unitPrice), [null, null, 0]);
  const missingPricePath = `/pending/${missingPrice.data.id}/confirm`;
  const manual = { operationId: operationId(), storePrices: [] };
  assert.equal((await request(missingPricePath, 'store-a', a, 'POST', manual)).status, 422);
  assert.equal((await request(missingPricePath, 'store-a', a, 'POST', {
    ...manual, manualPrices: [{ line: 0, price: 4.25 }, { line: 1, price: 3 }, { line: 2, price: 6 }],
  })).status, 422);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, [missingPrice.data]);
  const finalized = await request<ReceivingOrder>(missingPricePath, 'store-a', a, 'POST', {
    ...manual, manualPrices: [{ line: 0, price: 4.25 }, { line: 1, price: 3 }],
  });
  assert.equal(finalized.status, 200);
  assert.deepEqual(finalized.data.items.map((entry) => [entry.unitPrice, entry.actualBilledPrice]),
    [[4.25, 4.25], [3, 2], [0, 0]]);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, []);

  const withComparison = await request<PendingReceivingOrder>('/pending', 'store-a', a, 'POST', {
    ...stagedInput, operationId: operationId(),
    items: [{ ...item, unitPrice: 3.25 }, { ...item, barcode: '000200' }, item],
  });
  assert.equal(withComparison.status, 201);
  const prices = new Map<string, ReceivingPriceQuote>([
    ['000100', { barcode: '000100', price: 0, quantity: 0 }],
    ['000200', { barcode: '000200', price: 4.5, quantity: 20 }],
  ]);
  const decisions = {
    operationId: operationId(), filePrices: [{ line: 0, price: 0 }], storePrices: [{ line: 1, price: 4.5 }],
  };
  await assert.rejects(confirmPendingReceivingOrder(firstPool, withComparison.data.id, decisions, false, async () => {
    return new Map([['000100', { barcode: '000100', price: 0.25, quantity: 0 }], ['000200', prices.get('000200')!]]);
  }), /门店售价已变动/);
  assert.deepEqual((await request<PendingReceivingOrder[]>('/pending')).data, [withComparison.data]);
  const chosen = await confirmPendingReceivingOrder(firstPool, withComparison.data.id, decisions, false, async (barcodes) => {
    assert.deepEqual([...barcodes].sort(), ['000100', '000200']);
    return prices;
  });
  assert.deepEqual(chosen.items.map(({ unitPrice, previousStorePrice }) => [unitPrice, previousStorePrice]),
    [[3.25, 0], [4.5, null], [item.unitPrice, null]]);
  const reloaded = (await request<ReceivingOrder[]>('/orders')).data.find((order) => order.id === chosen.id);
  assert.equal(reloaded?.items[0].previousStorePrice, 0);
  const scanned = await request<ReceivingLineResult>(`/lines/${chosen.items[0].id}`, 'store-a', a, 'PATCH', {
    operationId: operationId(), delta: 1, scan: true,
  });
  assert.equal(scanned.data.item.previousStorePrice, 0);

  const retryOrder = await setReceivingOrderDirectImport(firstPool, chosen.id, scanned.data.version, true);
  const retryLine = retryOrder.items[0];
  const receipt = { operationId: operationId(), version: retryLine.version, missingQty: 0, newPrice: 3.25 };
  const target = randomUUID();
  let writes = 0;
  let loseResponse = true;
  const journal = new Map<string, number>();
  const writeStore = async ({ operationId: storeOperationId, stockDelta }: { operationId: string; stockDelta: number }) => {
    if (!journal.has(storeOperationId)) {
      journal.set(storeOperationId, stockDelta);
      writes++;
    }
    if (loseResponse) {
      loseResponse = false;
      throw serverError('Store connection dropped after the write');
    }
    return { stockChanged: journal.get(storeOperationId)! };
  };
  await assert.rejects(commitReceivingArrival(firstPool, retryLine.id, receipt, target, writeStore, async () => {}),
    /Store connection dropped/);
  await recordReceivingStoreFailure(firstPool, retryLine.id, receipt, 'Store connection dropped after the write');
  const pendingWrite = (await request<ReceivingOrder[]>('/orders')).data.find(order => order.id === chosen.id)?.items[0];
  assert.equal(pendingWrite?.storeReceiptPending?.operationId, receipt.operationId);
  assert.equal(pendingWrite?.storeFailure?.reason, 'Store connection dropped after the write');
  const recovered = await commitReceivingArrival(firstPool, retryLine.id, receipt, target, writeStore, async () => {});
  assert.equal(writes, 1);
  assert.equal(recovered.item.storeImported, true);
  assert.equal(recovered.item.storeImportPrice, 3.25);
  assert.ok(recovered.item.postedStockQty! > 0);
  assert.equal(recovered.item.storeFailure, undefined);
  assert.equal(recovered.item.storeReceiptPending, undefined);
});
