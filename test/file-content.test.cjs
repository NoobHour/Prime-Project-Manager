const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { DataSource } = require('typeorm');
const { isolateTransactions } = require('../dist/api/libs/shared/api/config/src/lib/sqlite-transactions');
const { prepareDatabase } = require('../dist/api/libs/shared/api/config/src/lib/prepare-database');
const { FileContent1792600000000 } = require('../dist/api/libs/shared/api/config/src/lib/migrations/file-content');

/** Accepts no input; returns a legacy database in a non-ASCII directory, with metadata after the blob as in upgraded installs. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-file-content-'));
  const directory = path.join(root, 'données');
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'session-key'), 'test signing key');
  const location = path.join(directory, 'prime.sqlite');
  const db = new Database(location);
  db.exec("CREATE TABLE filesys(id text PRIMARY KEY, name text, version integer, content blob, tags text NOT NULL DEFAULT '[]')");
  const insert = db.prepare('INSERT INTO filesys VALUES(?,?,?,?,?)');
  insert.run('large', 'large.bin', 4, Buffer.alloc(3 * 1024 * 1024, 7), '["site"]');
  insert.run('binary', 'binary.bin', 2, Buffer.from([0, 255, 13, 10, 0]), '[]');
  insert.run('empty', 'empty.bin', 1, Buffer.alloc(0), '[]');
  insert.run('missing', 'missing.bin', 9, null, '[]');
  const before = db.prepare('SELECT * FROM filesys ORDER BY id').all();
  db.close();
  return { root, directory, location, before };
}
/** Accepts a database path; runs the upgrade as the application does. */
async function migrate(location) {
  const db = await isolateTransactions(new DataSource({ type: 'better-sqlite3', database: location, entities: [], migrations: [FileContent1792600000000] })).initialize();
  try { await db.runMigrations(); }
  finally { await db.destroy(); }
}
/** Accepts a database path and query; returns its rows through a short-lived connection. */
function read(location, sql) {
  const db = new Database(location);
  try { return db.prepare(sql).all(); }
  finally { db.close(); }
}

test('the content upgrade is backed up, byte-exact, compact and repeat-safe', async () => {
  const { root, directory, location, before } = fixture();
  try {
    const original = fs.readFileSync(location);
    await prepareDatabase(location);
    const backups = path.join(directory, '.ppm-workflow-backups');
    const [backup] = fs.readdirSync(backups);
    assert.match(backup, /^before-file-content-[0-9a-f]{16}$/);
    assert.deepEqual(fs.readFileSync(path.join(backups, backup, 'prime.sqlite')), original);
    assert.equal(fs.readFileSync(path.join(backups, backup, 'session-key'), 'utf8'), 'test signing key');

    await migrate(location);
    assert.deepEqual(read(location, 'SELECT * FROM filesys ORDER BY id'), before.map(({ content, ...metadata }) => metadata));
    assert.deepEqual(
      read(location, 'SELECT fileId,content FROM file_content ORDER BY fileId'),
      before.filter((row) => row.content !== null).map((row) => ({ fileId: row.id, content: row.content })),
    );
    assert.ok(fs.statSync(location).size < original.length + 4 * 1024 * 1024, 'The upgrade must not double the database');

    await prepareDatabase(location);
    await migrate(location);
    assert.deepEqual(fs.readdirSync(backups), [backup]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a failed content upgrade rolls back completely', async () => {
  const { root, location, before } = fixture();
  try {
    const db = new Database(location);
    db.exec("CREATE TRIGGER fail_move BEFORE UPDATE ON filesys WHEN old.id='binary' BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    db.close();
    await assert.rejects(() => migrate(location), /interrupted/);
    assert.deepEqual(read(location, 'SELECT * FROM filesys ORDER BY id'), before);
    assert.deepEqual(read(location, "SELECT name FROM sqlite_master WHERE name='file_content'"), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a content upgrade killed before commit recovers before it is backed up', async () => {
  const { root, directory, location, before } = fixture();
  try {
    const script = `
      const { DataSource } = require('typeorm');
      const { FileContent1792600000000 } = require('./dist/api/libs/shared/api/config/src/lib/migrations/file-content');
      const db = new DataSource({ type: 'better-sqlite3', database: process.argv[1], entities: [] });
      db.initialize().then(async () => {
        await db.query('PRAGMA cache_size=10');
        const runner = db.createQueryRunner();
        await runner.startTransaction();
        await new FileContent1792600000000().up(runner);
        process.kill(process.pid, 'SIGKILL');
      });`;
    const result = spawnSync(process.execPath, ['-e', script, location], { cwd: path.resolve(__dirname, '..'), windowsHide: true, timeout: 30000 });
    assert.notEqual(result.status, 0);
    assert.ok(fs.existsSync(location + '-journal'), 'Expected an interrupted write to recover');
    await prepareDatabase(location);
    assert.equal(fs.existsSync(location + '-journal'), false);
    assert.deepEqual(read(location, 'SELECT * FROM filesys ORDER BY id'), before);
    const backups = path.join(directory, '.ppm-workflow-backups');
    assert.deepEqual(read(path.join(backups, fs.readdirSync(backups)[0], 'prime.sqlite'), 'SELECT * FROM filesys ORDER BY id'), before);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
