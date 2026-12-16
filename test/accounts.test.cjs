const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-accounts-test-'));
const password = 'Original-Fixture-2026!';
let User, UserService, JwtService, isolateTransactions, db, service, user;

/** Accepts no input; loads the compiled service only after pointing its runtime at this test's directory. */
before(() => {
  process.env.MGMT_DATA_DIR = directory;
  ({ JwtService } = require('@nestjs/jwt'));
  ({ isolateTransactions } = require('../dist/api/libs/shared/api/config/src/lib/sqlite-transactions'));
  ({ User } = require('../dist/api/libs/user/api/shared/src/lib/user.entity'));
  ({ UserService } = require('../dist/api/libs/user/api/shared/src/lib/user.service'));
});
/** Accepts no input; provides a fresh account database for each race. */
beforeEach(async () => {
  db = isolateTransactions(new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [User], synchronize: true }));
  await db.initialize();
  service = new UserService(db.getRepository(User), new JwtService({ secret: 'test-only' }));
  user = await service.register({ username: 'Casey', email: 'casey@example.test', password });
});
/** Accepts no input; closes the per-test database. */
afterEach(() => db.destroy());
/** Accepts no input; removes only this test's temporary directory. */
after(() => {
  assert.ok(directory.startsWith(path.join(os.tmpdir(), 'ppm-accounts-test-')));
  fs.rmSync(directory, { recursive: true, force: true });
});
/** Accepts an action; runs it once while a password is being hashed, making the race independent of timing. */
function whileHashing(action) {
  const hash = service.hashPassword.bind(service);
  service.hashPassword = async (value) => {
    const result = await hash(value);
    service.hashPassword = hash;
    await action();
    return result;
  };
}
/** Accepts changed fields; returns a complete profile submission for the fixture account. */
function edit(fields) {
  return { username: 'Casey', email: 'casey@example.test', bio: '', currentPassword: password, ...fields };
}
/** Accepts no input; returns the stored account. */
function stored() {
  return db.getRepository(User).findOneByOrFail({ id: user.id });
}

test('a password save cannot re-enable an account disabled while it was hashing', async () => {
  whileHashing(() => db.getRepository(User).update({ id: user.id }, { active: false, sessionVersion: () => 'sessionVersion + 1' }));
  await assert.rejects(() => service.updateUserInfo(user.id, edit({ password: 'Replacement-Fixture-2026!' })), { status: 409 });
  assert.equal((await stored()).active, false);
});

test('a password save cannot restore sessions revoked while it was hashing', async () => {
  whileHashing(() => db.getRepository(User).increment({ id: user.id }, 'sessionVersion', 5));
  await assert.rejects(() => service.updateUserInfo(user.id, edit({ password: 'Replacement-Fixture-2026!' })), { status: 409 });
  assert.equal((await stored()).sessionVersion, 5);
});

test('only one of two password changes verified against the same password succeeds', async () => {
  const winner = 'Winning-Fixture-2026!';
  whileHashing(() => service.updateUserInfo(user.id, edit({ password: winner })));
  await assert.rejects(() => service.updateUserInfo(user.id, edit({ password: 'Losing-Fixture-2026!' })), { status: 409 });
  assert.ok(await service.login({ email: 'casey@example.test', password: winner }));
});

test('a disabled account cannot edit itself', async () => {
  await db.getRepository(User).update({ id: user.id }, { active: false });
  await assert.rejects(() => service.updateUserInfo(user.id, edit({ bio: 'Changed' })), { status: 401 });
});

test('a registration that loses a race reports a conflict', async () => {
  const fields = { username: 'Robin', email: 'robin@example.test', password };
  whileHashing(() => service.register(fields));
  await assert.rejects(() => service.register(fields), { status: 409 });
});

test('renaming onto an existing identity reports a conflict', async () => {
  await service.register({ username: 'Robin', email: 'robin@example.test', password });
  await assert.rejects(() => service.updateUserInfo(user.id, edit({ username: 'Robin' })), { status: 409 });
  await assert.rejects(() => service.updateUserInfo(user.id, edit({ email: 'robin@example.test' })), { status: 409 });
});

test('ordinary edits save and credential changes still revoke older sessions', async () => {
  await service.updateUserInfo(user.id, edit({ bio: 'Site lead' }));
  assert.equal((await stored()).bio, 'Site lead');
  assert.equal((await stored()).sessionVersion, 0);
  const saved = await service.updateUserInfo(user.id, edit({ password: 'Replacement-Fixture-2026!' }));
  assert.equal(saved.sessionVersion, 1);
  assert.equal((await stored()).sessionVersion, 1);
});
