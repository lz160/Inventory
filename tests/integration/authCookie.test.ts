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
import type { UserRole } from '../../src/core/auth/permissions';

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

async function startFixture(secure: boolean, role: UserRole = 'staff') {
  const metaStore = new MetaStore(':memory:');
  const store = metaStore.createStore({ storeCode: 'TEST', storeName: 'Browser Test Store' });
  const other = metaStore.createStore({ storeCode: 'OTHER', storeName: 'Restricted Store' });
  metaStore.createUser({
    ...login, displayName: 'Receiving User', role,
    permissions: role === 'admin' ? ['user_mgmt'] : ['receiving'],
    isActive: true, allStores: false, assignedStoreIds: [store.id],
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

for (const role of ['admin', 'director', 'manager', 'staff'] as const) {
  test(`hourly password recheck applies to the correct roles (${role})`, async (t) => {
    const started = Date.now();
    const hour = 60 * 60 * 1000;
    t.mock.timers.enable({ apis: ['Date'], now: started });
    const { request, base, store, close } = await startFixture(false, role);
    t.after(close);
    const browser = { ...browserHeader, Origin: base };
    const signedIn = await request('/api/auth/login', 'POST', browser, login);
    assert.equal(signedIn.status, 200);
    const cookie = signedIn.headers.get('Set-Cookie')!.split(';')[0];
    const { data: loginState } = await signedIn.json();
    assert.equal(loginState.reauthRequired, false);
    assert.equal(loginState.reauthAt, role === 'staff' ? null : new Date(started + hour).toISOString());
    const headers = { ...browser, Cookie: cookie };
    if (role !== 'admin') {
      assert.equal((await request('/api/auth/select-store', 'POST', headers, { storeId: store.id })).status, 200);
    }
    const operate = () => role === 'admin' ? request('/api/users', 'GET', headers)
      : request('/api/parse-invoice', 'POST', headers);
    const normalStatus = role === 'admin' ? 200 : 204;
    t.mock.timers.setTime(started + hour - 1);
    assert.equal((await operate()).status, normalStatus);
    t.mock.timers.setTime(started + hour);
    const { data: status } = await (await request('/api/auth/status', 'GET', headers)).json();
    assert.equal(status.authenticated, true);
    assert.equal(status.reauthRequired, role !== 'staff');
    assert.equal(status.currentStore?.id ?? null, role === 'admin' ? null : store.id);
    if (role === 'staff') {
      assert.equal((await operate()).status, normalStatus);
      return;
    }

    const locked = await operate();
    assert.equal(locked.status, 423);
    assert.equal((await locked.json()).code, 42300);
    const unlock = (password: string, requestHeaders = headers) =>
      request('/api/auth/unlock', 'POST', requestHeaders, { password });
    assert.equal((await unlock(login.password, { ...headers, Origin: 'https://other.example' })).status, 403);
    assert.equal((await unlock('incorrect-password')).status, 422);
    assert.equal((await operate()).status, 423);
    const unlocked = await unlock(login.password);
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.headers.get('Set-Cookie'), null);
    assert.equal((await unlocked.json()).data.reauthAt, new Date(started + 2 * hour).toISOString());
    assert.equal((await operate()).status, normalStatus);

    t.mock.timers.setTime(started + 2 * hour);
    assert.equal((await operate()).status, 423);
    assert.equal((await request('/api/auth/logout', 'POST', headers)).status, 200);
    assert.equal((await unlock(login.password)).status, 401);
  });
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
