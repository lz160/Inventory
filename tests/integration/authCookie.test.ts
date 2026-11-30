import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { mountImsRoutes } from '../../src/imsApp';
import { MetaStore } from '../../src/core/db/metaStore';
import { SqliteSandbox } from '../../src/core/db/sqliteSandbox';
import { apiErrorMiddleware } from '../../src/core/http/envelope';
import { FinanceStore } from '../../src/modules/finance/store';

const browserHeader = { 'X-IMS-Browser': '1', 'Sec-Fetch-Site': 'same-origin' };
const login = { username: 'receiver', password: 'local-only-test-pass' };

test('login locks repeated failures by normalized account and returns a retry interval', async (t) => {
  const { request, close } = await startFixture(false);
  t.after(close);
  for (let failed = 0; failed < 8; failed++) {
    const refused = await request('/api/auth/login', 'POST', {}, { username: 'Receiver', password: 'fixture-incorrect' });
    assert.equal(refused.status, 401);
  }
  const limited = await request('/api/auth/login', 'POST', {}, login);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal(limited.headers.get('Set-Cookie'), null);
});

async function startFixture(secure: boolean) {
  const metaStore = new MetaStore(':memory:');
  const store = metaStore.createStore({ storeCode: 'TEST', storeName: 'Browser Test Store' });
  const other = metaStore.createStore({ storeCode: 'OTHER', storeName: 'Restricted Store' });
  metaStore.createUser({
    ...login, displayName: 'Receiving User', role: 'staff',
    permissions: ['receiving'], isActive: true, allStores: false, assignedStoreIds: [store.id],
  });

  const app = express();
  app.use(express.json());
  const previousAppUrl = process.env.APP_URL;
  const previousNodeEnv = process.env.NODE_ENV;
  if (secure) process.env.APP_URL = 'https://test.example';
  else delete process.env.APP_URL;
  process.env.NODE_ENV = secure ? 'production' : 'test';

  try {
    const { requireReceivingAuth } = mountImsRoutes(app, {
      dbMode: 'sqlite-seed',
      sandbox: new SqliteSandbox(':memory:'),
      metaStore,
      financeStore: new FinanceStore(':memory:', false),
    });
    // Exercise the same authentication and CSRF chain as the real parser without an AI service.
    app.post('/api/parse-invoice', ...requireReceivingAuth, (_req, res) => res.sendStatus(204));
    app.use('/api/parse-invoice', apiErrorMiddleware);
  } finally {
    if (previousAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousAppUrl;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  function request(path: string, method = 'GET', headers: HeadersInit = {}, body?: unknown) {
    const requestHeaders = new Headers(headers);
    if (body !== undefined) requestHeaders.set('Content-Type', 'application/json');
    return fetch(base + path, {
      method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  return {
    request, base, store, other,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

test('browser session restores assigned store after refresh and logout revokes the token', async (t) => {
  const { request, base, store, other, close } = await startFixture(false);
  t.after(close);
  const browser = { ...browserHeader, Origin: base };

  const deniedLogin = await request('/api/auth/login', 'POST', {
    ...browser, Origin: 'https://other.example',
  }, login);
  assert.equal(deniedLogin.status, 403);
  assert.equal(deniedLogin.headers.get('Set-Cookie'), null);

  const signedIn = await request('/api/auth/login', 'POST', browser, login);
  assert.equal(signedIn.status, 200);
  const result = (await signedIn.json()).data;
  assert.equal(result.token, undefined);
  const setCookie = signedIn.headers.get('Set-Cookie')!;
  assert.match(setCookie, /^ims_session=[a-f0-9]{64};/);
  assert.match(setCookie, /; HttpOnly/);
  assert.match(setCookie, /; SameSite=Strict/);
  assert.match(setCookie, /; Path=\//);
  assert.doesNotMatch(setCookie, /; Secure/);
  assert.match(setCookie, new RegExp(`Expires=${new Date(result.expiresAt).toUTCString()}`));
  const cookie = setCookie.split(';')[0];
  const api = { ...browser, Cookie: cookie };

  assert.equal((await request('/api/auth/select-store', 'POST', { Cookie: cookie }, { storeId: store.id })).status, 403);
  assert.equal((await request('/api/auth/select-store', 'POST', api, { storeId: other.id })).status, 403);
  assert.equal((await request('/api/auth/select-store', 'POST', api, { storeId: store.id })).status, 200);

  const restored = await request('/api/auth/status', 'GET', { Cookie: cookie });
  assert.equal(restored.headers.get('Cache-Control'), 'no-store');
  const status = (await restored.json()).data;
  assert.equal(status.user.username, login.username);
  assert.equal(status.currentStore.id, store.id);
  assert.equal(status.availableStores.length, 1);
  assert.equal(status.token, undefined);

  assert.equal((await request('/api/parse-invoice', 'POST', { Cookie: cookie })).status, 403);
  assert.equal((await request('/api/parse-invoice', 'POST', { ...api, 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await request('/api/parse-invoice', 'POST', api)).status, 204);
  const staleTab = await request('/api/parse-invoice', 'POST', {
    ...api, 'X-Store-Id': String(other.id),
  });
  assert.equal(staleTab.status, 409);


  const csrfLogout = await request('/api/auth/logout', 'POST', { Cookie: cookie });
  assert.equal(csrfLogout.status, 403);
  assert.equal(csrfLogout.headers.get('Set-Cookie'), null);
  const signedOut = await request('/api/auth/logout', 'POST', api);
  assert.equal(signedOut.status, 200);
  assert.match(signedOut.headers.get('Set-Cookie')!, /^ims_session=;/);
  assert.match(signedOut.headers.get('Set-Cookie')!, /Expires=Thu, 01 Jan 1970/);
  const replay = await request('/api/auth/status', 'GET', { Cookie: cookie });
  assert.equal((await replay.json()).data.authenticated, false);
  const token = cookie.slice('ims_session='.length);
  assert.equal((await request('/api/parse-invoice', 'POST', { Authorization: `Bearer ${token}` })).status, 401);
});

test('production browser sessions use a secure host-only cookie and API clients keep Bearer login', async (t) => {
  const { request, store, close } = await startFixture(true);
  t.after(close);

  const cookieLogin = await request('/api/auth/login', 'POST', {
    ...browserHeader, Origin: 'https://test.example',
  }, login);
  assert.equal(cookieLogin.status, 200);
  const cookie = cookieLogin.headers.get('Set-Cookie')!;
  assert.match(cookie, /^__Host-ims_session=[a-f0-9]{64};/);
  assert.match(cookie, /; Secure/);
  assert.match(cookie, /; HttpOnly/);
  assert.match(cookie, /; SameSite=Strict/);
  assert.match(cookie, /; Path=\//);
  assert.doesNotMatch(cookie, /; Domain=/i);
  assert.equal((await cookieLogin.json()).data.token, undefined);

  const legacy = await request('/api/auth/login', 'POST', {}, login);
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('Set-Cookie'), null);
  const token = (await legacy.json()).data.token;
  assert.match(token, /^[a-f0-9]{64}$/);
  const bearer = { Authorization: `Bearer ${token}` };
  assert.equal((await request('/api/auth/select-store', 'POST', bearer, { storeId: store.id })).status, 200);
  assert.equal((await request('/api/parse-invoice', 'POST', bearer)).status, 204);
  assert.equal((await request('/api/auth/logout', 'POST', bearer)).status, 200);
});
