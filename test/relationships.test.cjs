require('reflect-metadata');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { DataSource } = require('typeorm');
const { audit } = require('../tools/audit-workflows.cjs');
const lib = '../dist/api/libs/';
const config = lib + 'shared/api/config/src/lib/';
const { connectDatabase, prepareDatabase } = require(config + 'prepare-database');
const { isolateTransactions } = require(config + 'sqlite-transactions');
const { ForeignKeys1793000000000 } = require(config + 'migrations/foreign-keys');
const entities = [
  require(lib + 'user/api/shared/src/lib/user.entity').User,
  ...[['customer', 'Customer'], ['job', 'Job'], ['comment', 'Comment'], ['calendar', 'Calendar'], ['filesys', 'FileSys'], ['file-content', 'FileContent'], ['upload', 'Upload']]
    .map(([file, name]) => require(`${lib}customer/api/shared/src/lib/${file}.entity`)[name]),
];
const earlier = [
  ['planning-fields', 'PlanningFields1790700000000'], ['job-calendar', 'JobCalendar1790800000000'],
  ['job-discussions-file-tags', 'JobDiscussionsFileTags1790900000000'], ['workspace-workflows', 'WorkspaceWorkflows1792200000000'],
  ['file-content', 'FileContent1792600000000'],
].map(([file, name]) => require(`${config}migrations/${file}`)[name]);

let root, original, upgraded;
let next = 0;

/** Accepts a database path and work; returns its result, closing the connection. */
function withDatabase(location, work) {
  const db = new Database(location);
  try { return work(db); }
  finally { db.close(); }
}
/** Accepts a template path; returns a disposable copy. */
function copy(from) {
  const directory = path.join(root, `case-${next++}`);
  fs.mkdirSync(directory);
  const location = path.join(directory, 'prime.sqlite');
  fs.copyFileSync(from, location);
  return location;
}
/** Accepts a database path and migration; runs pending migrations as the application does. */
async function migrate(location, Migration = ForeignKeys1793000000000) {
  const db = await isolateTransactions(new DataSource({ type: 'better-sqlite3', database: location, entities, migrations: [...earlier, Migration] })).initialize();
  try { await db.runMigrations(); }
  finally { await db.destroy(); }
}
/** Accepts a connection; returns the definitions of everything in the database. */
const definitions = (db) => db.prepare('SELECT type,name,sql FROM sqlite_master ORDER BY type,name').all();
/** Accepts a connection; returns every stored column of every row, in storage order. */
function contents(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('migrations','typeorm_metadata','sqlite_sequence') ORDER BY name").pluck().all();
  return tables.map((table) => {
    const columns = db.pragma(`table_info("${table}")`).map((column) => `"${column.name}"`).sort();
    return [table, db.prepare(`SELECT ${columns.join(',')} FROM "${table}" ORDER BY rowid`).all()];
  });
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-relationships-'));
  original = path.join(root, 'original.sqlite');
  const db = await connectDatabase(new DataSource({ type: 'better-sqlite3', database: original, entities, synchronize: true, migrations: earlier }));
  await db.destroy();
  withDatabase(original, (raw) => raw.exec(`
    INSERT INTO user(id,email,username,password,version) VALUES('u','u@example.test','U','hash',1);
    INSERT INTO customer(id,slug,authorId,version) VALUES('c1','c','u',3),('c2','other','',1);
    INSERT INTO job(id,jobSlug,customerSlug,workKind,assigneeId,lane,version) VALUES('j1','j','c','customer','u','planned',7),('j2','i','','internal','','planned',1);
    INSERT INTO comment(id,customerSlug,jobSlug,authorId,version) VALUES('m','c','j','u',1),('team','__team__','','u',1),('internal','','i','',1);
    INSERT INTO calendar(id,calendarSlug,customerSlug,jobSlug,authorId,version) VALUES('e','e','c','','u',1),('ei','ei','','i','u',1);
    INSERT INTO filesys(id,customerSlug,jobSlug,authorId,version) VALUES('f','c','j','u',5);
    INSERT INTO file_content VALUES('f',X'00FF0D0A00');
    INSERT INTO saved_view VALUES('v','u','Mine','scope=mine');
    INSERT INTO job_follow VALUES('u','j');
    INSERT INTO update_read VALUES('u','i',0);
    INSERT INTO work_event(jobSlug,actorId,kind,beforeValue,afterValue,createdAt) VALUES('j','u','lane','','planned','t'),('j','u','lane','','active','t');
    INSERT INTO work_event(jobSlug,actorId,kind,beforeValue,afterValue,messageId,recipientId,createdAt) VALUES('j','u','message','','','m','u','t');
    INSERT INTO work_event(sequence,jobSlug,actorId,kind,beforeValue,afterValue,createdAt) VALUES(40,'j','u','lane','','','t');
    DELETE FROM work_event WHERE sequence=40;`));
  upgraded = copy(original);
  await migrate(upgraded);
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const cases = [
  ["customer SET authorId='x' WHERE slug='c'", 'customer', 'c1', 'authorId references user'],
  ["job SET customerSlug='x' WHERE jobSlug='j'", 'job', 'j', 'customerSlug references customer'],
  ["job SET assigneeId='x' WHERE jobSlug='j'", 'job', 'j', 'assigneeId references user'],
  ["job SET customerSlug='' WHERE jobSlug='j'", 'job', 'j', 'customer matches work kind'],
  ["job SET customerSlug='c' WHERE jobSlug='i'", 'job', 'i', 'customer matches work kind'],
  ["job SET workKind='other' WHERE jobSlug='j'", 'job', 'j', 'customer matches work kind'],
  ...[['comment', 'm'], ['calendar', 'e'], ['filesys', 'f']].flatMap(([table, id]) => [
    [`${table} SET customerSlug='x',jobSlug='' WHERE id='${id}'`, table, id, 'customerSlug references customer'],
    [`${table} SET jobSlug='x' WHERE id='${id}'`, table, id, 'jobSlug+customerSlug references job'],
    [`${table} SET customerSlug='other',jobSlug='j' WHERE id='${id}'`, table, id, 'jobSlug+customerSlug references job'],
    [`${table} SET customerSlug='',jobSlug='j' WHERE id='${id}'`, table, id, 'jobSlug+customerSlug references job'],
    [`${table} SET authorId='x' WHERE id='${id}'`, table, id, 'authorId references user'],
    [`${table} SET customerSlug='',jobSlug='' WHERE id='${id}'`, table, id, 'has a customer, job or team board'],
  ]),
  ["comment SET jobSlug='j' WHERE id='team'", 'comment', 'team', 'jobSlug+customerSlug references job'],
  ["comment SET jobSlug='x',deletedDate='2026-01-01' WHERE id='m'", 'comment', 'm', 'jobSlug+customerSlug references job'],
  ["calendar SET customerSlug='__team__' WHERE id='e'", 'calendar', 'e', 'customerSlug references customer'],
  ["filesys SET customerSlug='__team__',jobSlug='' WHERE id='f'", 'filesys', 'f', 'customerSlug references customer'],
  ["file_content SET fileId='x'", 'file_content', 'x', 'fileId references filesys'],
  ["saved_view SET userId='x'", 'saved_view', 'v', 'userId references user'],
  ["job_follow SET userId='x'", 'job_follow', 'x/j', 'userId references user'],
  ["job_follow SET jobSlug='x'", 'job_follow', 'u/x', 'jobSlug references job'],
  ["update_read SET userId='x'", 'update_read', 'x/i', 'userId references user'],
  ["update_read SET jobSlug='x'", 'update_read', 'u/x', 'jobSlug references job'],
  ["work_event SET jobSlug='x' WHERE sequence=1", 'work_event', 1, 'jobSlug references job'],
  ["work_event SET actorId='x' WHERE sequence=1", 'work_event', 1, 'actorId references user'],
  ["work_event SET recipientId='x' WHERE sequence=1", 'work_event', 1, 'recipientId references user'],
  ["work_event SET messageId='x' WHERE sequence=1", 'work_event', 1, 'messageId references comment'],
];

test('the audit, the upgrade and SQLite all reject the same broken rows', async (t) => {
  for (const [change, table, id, rule] of cases)
    await t.test(change, async () => {
      const location = copy(original);
      withDatabase(location, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec('UPDATE ' + change);
      });
      const found = (await audit(location)).brokenRelationships;
      assert.ok(found.some((row) => row.table === table && row.id === id && row.rule === rule), JSON.stringify(found));

      const unchanged = withDatabase(location, (db) => [definitions(db), contents(db)]);
      await assert.rejects(() => migrate(location), (error) => error.message.includes(`${table} (${rule}): ${id}`));
      assert.deepEqual(withDatabase(location, (db) => [definitions(db), contents(db)]), unchanged);

      withDatabase(copy(upgraded), (db) =>
        assert.throws(() => db.exec('UPDATE ' + change), /FOREIGN KEY constraint failed|CHECK constraint failed/));
    });
});

test('the upgrade preserves every row, index and event sequence', async () => {
  assert.deepEqual((await audit(original)).brokenRelationships, []);
  assert.deepEqual((await audit(upgraded)).brokenRelationships, []);
  assert.deepEqual(withDatabase(upgraded, contents), withDatabase(original, contents));
  const indexes = (db) => db.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all();
  assert.deepEqual(withDatabase(upgraded, indexes), withDatabase(original, indexes));
  withDatabase(copy(upgraded), (db) => {
    const keys = db.prepare("SELECT DISTINCT m.name,f.id FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type='table'").all();
    assert.equal(keys.length, 22);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    const added = db.prepare("INSERT INTO work_event(jobSlug,actorId,kind,beforeValue,afterValue,createdAt) VALUES('j','u','lane','','','t')").run();
    assert.equal(Number(added.lastInsertRowid), 41, 'A deleted event sequence must not be reused');
  });
});

test('a fresh schema matches an upgraded one', async () => {
  const location = path.join(root, 'fresh.sqlite');
  const db = await connectDatabase(isolateTransactions(new DataSource({ type: 'better-sqlite3', database: location, entities, synchronize: true, migrations: [...earlier, ForeignKeys1793000000000] })));
  await db.destroy();
  assert.deepEqual(withDatabase(location, definitions), withDatabase(upgraded, definitions));
});

test('the upgrade restores the index that new databases from earlier versions lacked', async () => {
  const location = copy(original);
  withDatabase(location, (db) => db.exec('DROP INDEX IDX_calendar_range'));
  await migrate(location);
  assert.deepEqual(withDatabase(location, (db) => db.prepare("SELECT name FROM sqlite_master WHERE name='IDX_calendar_range'").pluck().all()), ['IDX_calendar_range']);
});

test('parents with dependants cannot be deleted, while archive, soft delete and file cascade work', () => {
  withDatabase(copy(upgraded), (db) => {
    for (const sql of ["user WHERE id='u'", "customer WHERE slug='c'", "job WHERE jobSlug='j'", "comment WHERE id='m'"])
      assert.throws(() => db.exec('DELETE FROM ' + sql), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.exec("UPDATE customer SET slug='renamed' WHERE slug='c'"), /FOREIGN KEY constraint failed/);
    db.exec("UPDATE customer SET isArchived=1,deletedDate='2026-01-01' WHERE slug='c'; UPDATE job SET deletedDate='2026-01-01' WHERE jobSlug='j'");
    db.exec("DELETE FROM filesys WHERE id='f'");
    assert.equal(db.prepare('SELECT count(*) FROM file_content').pluck().get(), 0);
  });
});

test('the application connection enforces keys after migrating', async () => {
  const location = copy(original);
  const db = await connectDatabase(isolateTransactions(new DataSource({ type: 'better-sqlite3', database: location, entities, migrations: [...earlier, ForeignKeys1793000000000] })));
  try {
    assert.equal((await db.query('PRAGMA foreign_keys'))[0].foreign_keys, 1);
    await assert.rejects(() => db.query("UPDATE job SET assigneeId='x'"), /FOREIGN KEY constraint failed/);
    await assert.rejects(() => db.transaction((manager) => manager.query("UPDATE comment SET authorId='x'")), /FOREIGN KEY constraint failed/);
  } finally { await db.destroy(); }
});

test('a failure after rebuilding rolls back every table', async () => {
  class Interrupted extends ForeignKeys1793000000000 {
    async up(runner) {
      await super.up(runner);
      throw new Error('interrupted');
    }
  }
  const location = copy(original);
  const unchanged = withDatabase(location, (db) => [definitions(db), contents(db)]);
  await assert.rejects(() => migrate(location, Interrupted), /interrupted/);
  assert.deepEqual(withDatabase(location, (db) => [definitions(db), contents(db)]), unchanged);
});

test('the upgrade will not rebuild while cascades are live', async () => {
  const location = copy(original);
  const db = await new DataSource({ type: 'better-sqlite3', database: location, entities }).initialize();
  try { await assert.rejects(() => new ForeignKeys1793000000000().up(db.createQueryRunner()), /suspends enforcement/); }
  finally { await db.destroy(); }
});

test('moving file bytes does not double the database', async () => {
  const location = copy(original);
  withDatabase(location, (db) => {
    const file = db.prepare("INSERT INTO filesys(id,customerSlug,authorId,version) VALUES(?,'c','u',1)");
    const content = db.prepare('INSERT INTO file_content VALUES(?,randomblob(1048576))');
    for (let i = 0; i < 8; i++) { file.run('big-' + i); content.run('big-' + i); }
  });
  const size = fs.statSync(location).size;
  await migrate(location);
  assert.ok(fs.statSync(location).size < size + 2 * 1024 * 1024, 'Expected freed pages to be reused');
});

test('the key upgrade is backed up once and not after it has run', async () => {
  const location = copy(original);
  const backups = path.join(path.dirname(location), '.ppm-workflow-backups');
  await prepareDatabase(location);
  await prepareDatabase(location);
  const [backup] = fs.readdirSync(backups);
  assert.match(backup, /^before-foreign-keys-[0-9a-f]{16}$/);
  await migrate(location);
  await prepareDatabase(location);
  assert.deepEqual(fs.readdirSync(backups), [backup]);
});

test('startup refuses orphans and names them', () => {
  const location = copy(original);
  withDatabase(location, (db) => db.exec("UPDATE job SET customerSlug='gone' WHERE jobSlug='j'"));
  const result = spawnSync(process.execPath, ['dist/api/apps/api/src/main.js'], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, MGMT_DATA_DIR: path.dirname(location), MGMT_PORT: '39951', MGMT_ORIGIN: 'http://localhost:39951' },
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /job \(customerSlug references customer\): j/);
});

test('the audit reads databases from before workflows and file content', async () => {
  const location = path.join(root, 'legacy.sqlite');
  withDatabase(location, (db) => db.exec(`
    CREATE TABLE customer(slug text);
    CREATE TABLE job(jobSlug text, customerSlug text, lane text, isActive integer, isComplete integer, isArchived integer, deletedDate text);
    CREATE TABLE comment(id text, customerSlug text);
    INSERT INTO customer VALUES('c');
    INSERT INTO job VALUES('ok','c','',0,0,0,NULL),('orphan','','',0,0,0,NULL);
    INSERT INTO comment VALUES('general','c'),('team','__team__'),('lost','gone'),('unscoped',NULL)`));
  assert.deepEqual((await audit(location)).brokenRelationships, [
    { table: 'comment', id: 'lost', rule: 'customerSlug references customer' },
    { table: 'job', id: 'orphan', rule: 'customer matches work kind' },
    { table: 'comment', id: 'unscoped', rule: 'has a customer, job or team board' },
  ]);
});
