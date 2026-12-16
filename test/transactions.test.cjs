const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DataSource, EntitySchema } = require('typeorm');
const { isolateTransactions } = require('../dist/api/libs/shared/api/config/src/lib/sqlite-transactions');

const Row = new EntitySchema({ name: 'row', columns: { id: { type: 'text', primary: true }, done: { type: 'integer' } } });
/** Accepts an optional path; returns an initialized, isolated fixture database. */
async function open(database = ':memory:') {
  return isolateTransactions(new DataSource({ type: 'better-sqlite3', database, entities: [Row], synchronize: true })).initialize();
}
/** Accepts a seed; returns a repeatable random-number function. */
function random(seed) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
}
/** Accepts a random choice; yields through no wait, a microtask or the event loop. */
function pause(value) {
  return value < 0.4 ? undefined : value < 0.8 ? Promise.resolve() : new Promise((resolve) => setImmediate(resolve));
}
/** Accepts a database; asserts that nothing partial remains and the connection still accepts writes. */
async function recovered(db) {
  assert.deepEqual(await db.query("SELECT id FROM row WHERE id LIKE 'partial%'"), []);
  await db.getRepository(Row).save({ id: 'after', done: 1 });
  assert.ok(await db.getRepository(Row).findOneBy({ id: 'after' }));
}
/** Accepts a manager; writes a row that must disappear when its transaction fails. */
function partial(manager) {
  return manager.query("INSERT INTO row VALUES('partial',1)");
}

test('concurrent writes, reads, rollbacks and savepoints stay isolated', { timeout: 120000 }, async () => {
  for (let seed = 1; seed <= 400; seed++) {
    const db = await open(), next = random(seed), expected = new Set();
    await Promise.all(Array.from({ length: 40 }, async (_, index) => {
      const id = 'r' + index, kind = next(), waits = [next(), next(), next()], fail = next() < 0.5;
      await pause(waits[0]);
      if (kind < 0.2) { await db.query('INSERT INTO row VALUES(?,1)', [id]); expected.add(id); }
      else if (kind < 0.4) { await db.getRepository(Row).save({ id, done: 1 }); expected.add(id); }
      else if (kind < 0.55) assert.deepEqual(await db.query('SELECT id FROM row WHERE done=0'), [], 'Saw an uncommitted row');
      else {
        const work = db.transaction(async (manager) => {
          await manager.getRepository(Row).save({ id, done: 0 });
          await pause(waits[1]);
          await manager.transaction(async (inner) => {
            await inner.query('INSERT INTO row VALUES(?,0)', [id + '-inner']);
            throw new Error('inner');
          }).catch((error) => assert.equal(error.message, 'inner'));
          await pause(waits[2]);
          await manager.query('UPDATE row SET done=1 WHERE id=?', [id]);
          if (fail) throw new Error('planned');
        });
        if (fail) await assert.rejects(work, /planned/);
        else { await work; expected.add(id); }
      }
    }));
    assert.deepEqual((await db.query('SELECT id FROM row')).map((row) => row.id).sort(), [...expected].sort(), 'seed ' + seed);
    await db.destroy();
  }
});

for (const [name, run] of Object.entries({
  'DataSource.transaction': (db, work) => db.transaction(work),
  'manager.transaction': (db, work) => db.manager.transaction(work),
  'repository.manager.transaction': (db, work) => db.getRepository(Row).manager.transaction(work),
  'transaction with an isolation level': (db, work) => db.transaction('SERIALIZABLE', work),
})) {
  test(name + ' rejects root-repository use instead of deadlocking', { timeout: 10000 }, async () => {
    const db = await open();
    for (const misuse of [() => db.query('SELECT 1'), () => db.getRepository(Row).find(), () => db.transaction(async () => {})]) {
      await assert.rejects(() => run(db, async (manager) => {
        await partial(manager);
        await new Promise((resolve) => setImmediate(resolve));
        await misuse();
      }), /transaction manager/);
      await recovered(db);
    }
    await db.destroy();
  });
}

test('a statement that aborts the transaction cannot partly commit', { timeout: 10000 }, async () => {
  const db = await open();
  await db.query("CREATE TRIGGER abort_row BEFORE INSERT ON row WHEN new.done=9 BEGIN SELECT RAISE(ROLLBACK,'aborted'); END");
  await assert.rejects(() => db.transaction(async (manager) => {
    await partial(manager);
    await manager.query("INSERT INTO row VALUES('bad',9)").catch(() => {});
    await manager.query("INSERT INTO row VALUES('partial-late',1)");
  }), /already rolled back/);
  await recovered(db);
  await db.destroy();
});

test('a failed commit frees the connection and enforces foreign keys', { timeout: 10000 }, async () => {
  const db = await open();
  await db.query('CREATE TABLE child(parent text REFERENCES row(id) DEFERRABLE INITIALLY DEFERRED)');
  await assert.rejects(() => db.transaction(async (manager) => {
    await partial(manager);
    await manager.query("INSERT INTO child VALUES('missing')");
  }), /FOREIGN KEY/);
  await recovered(db);
  // sql.js silently switched this off after its first save.
  assert.equal((await db.query('PRAGMA foreign_keys'))[0].foreign_keys, 1);
  await db.destroy();
});

test('a failed BEGIN frees the connection', { timeout: 10000 }, async () => {
  const db = await open();
  db.driver.databaseConnection.exec('BEGIN');
  await assert.rejects(() => db.transaction(async () => {}), /within a transaction/);
  await recovered(db);
  await db.destroy();
});

test('a full disk rejects the write without keeping any of it', { timeout: 10000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-full-disk-'));
  const db = await open(path.join(directory, 'test.sqlite'));
  try {
    const native = db.driver.databaseConnection;
    native.pragma('max_page_count=' + (native.pragma('page_count', { simple: true }) + 3));
    await assert.rejects(() => db.transaction(async (manager) => {
      await partial(manager);
      await manager.query('INSERT INTO row VALUES(hex(randomblob(100000)),1)');
    }), /full/);
    native.pragma('max_page_count=1000000');
    await recovered(db);
  } finally {
    await db.destroy();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a forgotten await cannot write after its transaction ended', { timeout: 10000 }, async () => {
  const db = await open();
  let finished, late;
  const ended = new Promise((resolve) => (finished = resolve));
  await db.transaction(async (manager) => {
    late = assert.rejects(ended.then(() => partial(manager)), /released/);
  });
  finished();
  await late;
  await recovered(db);
  await db.destroy();
});
