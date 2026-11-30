import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MetaStore } from '../../src/core/db/metaStore';

test('session reauthentication migrates SQLite sessions and only stamps a valid matching session', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ims-session-reauth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'identity.sqlite');
  const original = new MetaStore(file);
  const store = original.createStore({ storeCode: 'TEST', storeName: 'Test Store' });
  const oldPassword = 'Test-only password 01!';
  const newPassword = 'Test-only password 02!';
  const user = original.createUser({
    username: 'test-director', displayName: 'Test Director', password: oldPassword,
    role: 'director', permissions: ['receiving'], allStores: false, assignedStoreIds: [store.id],
  });
  const initial = original.createUserSession(user.id, store.id);
  assert.equal(original.verifyUserSessionToken(initial.token)?.passwordVerifiedAt, initial.verifiedAt);

  // Recreate a pre-migration table while keeping the existing account and valid token.
  const oldDb = new DatabaseSync(file);
  oldDb.exec('ALTER TABLE user_sessions DROP COLUMN password_verified_at');
  oldDb.close();

  const migrated = new MetaStore(file);
  assert.equal(migrated.verifyUserSessionToken(initial.token)?.passwordVerifiedAt, null);
  assert.equal(migrated.verifyUserSessionToken(initial.token)?.activeStore?.id, store.id);
  assert.equal(await migrated.verifyUserPasswordForUnlock(user.id, 'Incorrect password'), null);
  const hash = await migrated.verifyUserPasswordForUnlock(user.id, oldPassword);
  assert.ok(hash);
  assert.equal(migrated.markSessionPasswordVerified(initial.token, user.id + 1, hash), null);
  assert.equal(migrated.markSessionPasswordVerified(initial.token, user.id, 'Not the verified hash'), null);
  assert.equal(migrated.verifyUserSessionToken(initial.token)?.passwordVerifiedAt, null);

  const marked = migrated.markSessionPasswordVerified(initial.token, user.id, hash);
  assert.ok(marked);
  const reopened = new MetaStore(file);
  assert.equal(reopened.verifyUserSessionToken(initial.token)?.passwordVerifiedAt, marked.verifiedAt);
  assert.equal(reopened.verifyUserSessionToken(initial.token)?.expiresAt, initial.expiresAt);

  reopened.updateUser(user.id, { password: newPassword, keepToken: initial.token });
  assert.equal(reopened.markSessionPasswordVerified(initial.token, user.id, hash), null);
  const newHash = await reopened.verifyUserPasswordForUnlock(user.id, newPassword);
  assert.ok(newHash);
  assert.ok(reopened.markSessionPasswordVerified(initial.token, user.id, newHash));
  reopened.revokeUserSessionToken(initial.token);
  assert.equal(reopened.markSessionPasswordVerified(initial.token, user.id, newHash), null);

  const expired = reopened.createUserSession(user.id, store.id, newHash);
  const clockFixture = new DatabaseSync(file);
  clockFixture.prepare('UPDATE user_sessions SET expires_at = ?').run('2020-01-01T00:00:00.000Z');
  clockFixture.close();
  assert.equal(reopened.markSessionPasswordVerified(expired.token, user.id, newHash), null);
});
