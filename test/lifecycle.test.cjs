require('reflect-metadata');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');
const { DataSource } = require('typeorm');
const { audit } = require('../tools/audit-workflows.cjs');
const lib = '../dist/api/libs/';
const config = lib + 'shared/api/config/src/lib/';
const { connectDatabase, prepareDatabase } = require(config + 'prepare-database');
const { isolateTransactions } = require(config + 'sqlite-transactions');
const { jobLanes, customerLanes } = require(lib + 'customer/api/handlers/src/lib/lifecycle');
const entities = [
  require(lib + 'user/api/shared/src/lib/user.entity').User,
  ...[['customer', 'Customer'], ['job', 'Job'], ['comment', 'Comment'], ['calendar', 'Calendar'], ['filesys', 'FileSys'], ['file-content', 'FileContent'], ['upload', 'Upload']]
    .map(([file, name]) => require(`${lib}customer/api/shared/src/lib/${file}.entity`)[name]),
];
const migrations = [
  ['planning-fields', 'PlanningFields1790700000000'], ['job-calendar', 'JobCalendar1790800000000'],
  ['job-discussions-file-tags', 'JobDiscussionsFileTags1790900000000'], ['workspace-workflows', 'WorkspaceWorkflows1792200000000'],
  ['file-content', 'FileContent1792600000000'], ['foreign-keys', 'ForeignKeys1793000000000'], ['lifecycle-lanes', 'LifecycleLanes1797500000000'],
].map(([file, name]) => require(`${config}migrations/${file}`)[name]);

let root;
let next = 0;
before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-lifecycle-')); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

/** Accepts a database path and work; returns its result, closing the connection. */
function withDatabase(location, work) {
  const db = new Database(location);
  try { return work(db); }
  finally { db.close(); }
}
/** Accepts no input; returns an unused database path in a directory of its own. */
function location() {
  const directory = path.join(root, `case-${next++}`);
  fs.mkdirSync(directory);
  return path.join(directory, 'prime.sqlite');
}

// Written out, rather than imported, so the test states the upgrade's rules independently.
// As lane and active/complete/archived flags: what commits 9d56fe3 and 66bd464 stored in normal use.
const leftovers = {
  'planned:100': 'created',
  'complete:110': 'completed with Active still ticked',
  'archived:101': 'archived with Active still ticked',
  'archived:011': 'archived after completion',
  'archived:111': 'archived with both still ticked',
};
const jobs = [];
for (const lane of ['', 'planned', 'active', 'complete', 'archived', 'unknown'])
  for (const isActive of [0, 1]) for (const isComplete of [0, 1]) for (const isArchived of [0, 1]) {
    const implied = isArchived ? 'archived' : isComplete ? 'complete' : isActive ? 'active' : 'planned';
    const leftover = leftovers[`${lane}:${isActive}${isComplete}${isArchived}`];
    const clear = isActive + isComplete + isArchived <= 1 && (lane === '' || lane === implied);
    jobs.push({ id: `job-${jobs.length}`, lane, isActive, isComplete, isArchived, deleted: jobs.length % 2, expected: leftover ? lane : clear ? implied : null });
  }
const customers = [];
for (const isLead of [0, 1]) for (const isActive of [0, 1]) for (const isComplete of [0, 1]) for (const isArchived of [0, 1]) for (const deleted of [0, 1]) {
  const expected = isLead && isComplete ? null : isLead ? 'lead' : isComplete ? 'complete' : 'active';
  customers.push({ id: `customer-${customers.length}`, isLead, isActive, isComplete, isArchived, deleted, expected });
}

test('the audit reports every ambiguous status, including soft-deleted and customer rows', async () => {
  const file = location();
  withDatabase(file, (db) => {
    db.exec(`CREATE TABLE job(jobSlug text, customerSlug text, lane text, isActive integer, isComplete integer, isArchived integer, deletedDate text);
      CREATE TABLE customer(slug text, lane text, level text, isLead integer, isActive integer, isComplete integer, isArchived integer, deletedDate text)`);
    const job = db.prepare('INSERT INTO job VALUES(?,?,?,?,?,?,?)');
    for (const row of jobs) job.run(row.id, 'customer-0', row.lane, row.isActive, row.isComplete, row.isArchived, row.deleted ? '2026-01-01' : null);
    const customer = db.prepare("INSERT INTO customer VALUES(?,'','',?,?,?,?,?)");
    for (const row of customers) customer.run(row.id, row.isLead, row.isActive, row.isComplete, row.isArchived, row.deleted ? '2026-01-01' : null);
    db.exec("INSERT INTO customer VALUES('has-lane','lead','',0,1,0,0,NULL),('has-level','','gold',0,1,0,0,NULL),('not-boolean','','',2,0,0,0,NULL)");
  });
  const { conflicts, jobs: live } = await audit(file);
  const found = (table) => [...new Set(conflicts.filter((row) => row.table === table).map((row) => row.id))].sort();
  assert.deepEqual(found('job'), jobs.filter((row) => !row.expected).map((row) => row.id).sort());
  assert.deepEqual(found('customer'), [...customers.filter((row) => !row.expected).map((row) => row.id), 'has-lane', 'has-level', 'not-boolean'].sort());
  for (const row of [...jobs, ...customers].filter((item) => !item.expected))
    assert.ok(conflicts.filter((item) => item.id === row.id).every((item) => item.deleted === !!row.deleted), row.id);
  assert.deepEqual(conflicts.find((row) => row.id === 'has-level').stored, { lane: '', isLead: 0, isActive: 1, isComplete: 0, level: 'gold' });
  assert.equal(live, jobs.filter((row) => !row.deleted).length);
});

// The tables exactly as released before workflows; today's entities can no longer create them.
const releasedTables = `
  CREATE TABLE "customer" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "deletedDate" datetime, "version" integer NOT NULL, "slug" varchar NOT NULL, "name" varchar NOT NULL DEFAULT (''), "email" varchar NOT NULL DEFAULT (''), "body" varchar NOT NULL DEFAULT (''), "authorId" varchar NOT NULL DEFAULT (''), "jobList" text NOT NULL DEFAULT ('[]'), "calendar" text NOT NULL DEFAULT ('[]'), "phone" varchar NOT NULL DEFAULT (''), "address" varchar NOT NULL DEFAULT (''), "isLead" boolean NOT NULL DEFAULT (0), "isActive" boolean NOT NULL DEFAULT (0), "isComplete" boolean NOT NULL DEFAULT (0), "avatar" varchar NOT NULL DEFAULT (''), "level" varchar NOT NULL DEFAULT (''), "lane" varchar NOT NULL DEFAULT (''), "isArchived" boolean NOT NULL DEFAULT (0), "cstmrFilesShortL" text NOT NULL DEFAULT ('[]'), CONSTRAINT "UQ_3e196ffd4ce7019a86f15d6fc20" UNIQUE ("slug"));
  CREATE TABLE "job" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "deletedDate" datetime, "version" integer NOT NULL, "assigneeId" varchar NOT NULL DEFAULT (''), "dueDate" varchar NOT NULL DEFAULT (''), "priority" varchar NOT NULL DEFAULT ('normal'), "taskList" text NOT NULL DEFAULT ('[]'), "jobSlug" varchar NOT NULL, "customerSlug" varchar NOT NULL DEFAULT (''), "count" integer NOT NULL DEFAULT (0), "isActive" boolean NOT NULL DEFAULT (0), "isComplete" boolean NOT NULL DEFAULT (0), "isArchived" boolean NOT NULL DEFAULT (0), "name" varchar NOT NULL DEFAULT (''), "body" varchar NOT NULL DEFAULT (''), "lane" varchar NOT NULL DEFAULT (''), CONSTRAINT "UQ_415c75631b916c166ec6cb05fd5" UNIQUE ("jobSlug"));
  CREATE INDEX "IDX_job_assignee_due" ON "job" ("assigneeId", "dueDate");`;
// How many migrations each kind of existing installation has already run.
const releases = { 'before-workflows': 3, 'before-foreign-keys': 5, 'before-lifecycle': 6 };

/** Accepts a database path and how many migrations to run; applies them as the application does. */
async function migrate(file, count = migrations.length, synchronize = false) {
  const db = await connectDatabase(isolateTransactions(new DataSource({ type: 'better-sqlite3', database: file, entities, synchronize, migrations: migrations.slice(0, count) })));
  await db.destroy();
}
/** Accepts a release; returns a database laid out as that release left it, holding every unambiguous status and its dependants. */
async function released(release) {
  const file = location();
  const source = await new DataSource({ type: 'better-sqlite3', database: file, entities, synchronize: true }).initialize();
  await source.destroy();
  withDatabase(file, (db) => db.exec(`DROP TABLE job; DROP TABLE customer; DROP TABLE file_content; ALTER TABLE filesys ADD COLUMN content blob; ${releasedTables}`));
  await migrate(file, releases[release]);
  withDatabase(file, (db) => {
    const customer = db.prepare("INSERT INTO customer(id,slug,name,isLead,isActive,isComplete,isArchived,deletedDate,updatedAt,version) VALUES(?,?,'Customer',?,?,?,?,?,'2026-02-03 04:05:06',3)");
    for (const row of customers.filter((item) => item.expected))
      customer.run(row.id, row.id, row.isLead, row.isActive, row.isComplete, row.isArchived, row.deleted ? '2026-01-01' : null);
    customer.run('parent', 'parent', 0, 1, 0, 0, null);
    const job = db.prepare(`INSERT INTO job(id,jobSlug,customerSlug,name,lane,isActive,isComplete,isArchived,deletedDate,updatedAt,version,taskList) VALUES(?,?,'parent','Job',?,?,?,?,?,'2026-02-03 04:05:06',7,'[{"id":"step","title":"Inspect","done":false}]')`);
    for (const row of jobs.filter((item) => item.expected))
      job.run(row.id, row.id, row.lane, row.isActive, row.isComplete, row.isArchived, row.deleted ? '2026-01-01' : null);
    job.run('blank-active', 'blank-active', '', 1, 0, 0, null);
    job.run('old-created', 'old-created', 'planned', 1, 0, 0, null);
    db.exec(`INSERT INTO comment(id,customerSlug,jobSlug,body,version) VALUES('note','parent','blank-active','Kept',2);
      INSERT INTO calendar(id,calendarSlug,customerSlug,jobSlug,version) VALUES('visit','visit','parent','blank-active',4);
      INSERT INTO filesys(id,customerSlug,jobSlug,version) VALUES('file','parent','blank-active',5)`);
    if (release === 'before-workflows') db.exec("UPDATE filesys SET content=X'00FF0D0A00'");
    else db.exec("INSERT INTO file_content VALUES('file',X'00FF0D0A00')");
  });
  return file;
}
/** Accepts a connection; returns everything the upgrade must leave as it found it. */
function preserved(db) {
  const separate = db.prepare("SELECT 1 FROM sqlite_master WHERE name='file_content'").get();
  return {
    customer: db.prepare('SELECT id,slug,name,isArchived,deletedDate,createdAt,updatedAt,version FROM customer ORDER BY id').all(),
    job: db.prepare('SELECT id,jobSlug,customerSlug,name,deletedDate,createdAt,updatedAt,version,taskList FROM job ORDER BY id').all(),
    comment: db.prepare('SELECT id,customerSlug,jobSlug,body,version FROM comment').all(),
    calendar: db.prepare('SELECT id,customerSlug,jobSlug,version FROM calendar').all(),
    file: db.prepare('SELECT id,customerSlug,jobSlug,version FROM filesys').all(),
    bytes: db.prepare(separate ? 'SELECT hex(content) FROM file_content' : 'SELECT hex(content) FROM filesys').pluck().all(),
  };
}
/** Accepts a connection; returns the database's definitions and every stored row. */
function everything(db) {
  const schema = db.prepare('SELECT type,name,sql FROM sqlite_master ORDER BY type,name').all();
  return [schema, schema.filter((item) => item.type === 'table').map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all())];
}
/** Accepts a connection and table; returns its columns and foreign keys, independent of their storage order. */
function shape(db, table) {
  return {
    columns: db.pragma(`table_info("${table}")`).map((column) => column.name).sort(),
    keys: db.pragma(`foreign_key_list("${table}")`).map((key) => `${key.from}>${key.table}.${key.to}`).sort(),
  };
}

for (const release of Object.keys(releases))
  test(`${release}: the upgrade backs up, converts every clear status and keeps everything else`, async () => {
    const file = await released(release);
    const original = fs.readFileSync(file);
    const kept = withDatabase(file, preserved);
    assert.deepEqual((await audit(file)).conflicts, []);
    await prepareDatabase(file);
    const backups = path.join(path.dirname(file), '.ppm-workflow-backups');
    const [backup] = fs.readdirSync(backups);
    assert.ok(backup.startsWith(release + '-'), backup);
    assert.deepEqual(fs.readFileSync(path.join(backups, backup, 'prime.sqlite')), original);

    await migrate(file);
    const fresh = location();
    await migrate(fresh, migrations.length, true);
    withDatabase(file, (db) => {
      assert.deepEqual(preserved(db), kept);
      const lane = (table, id) => db.prepare(`SELECT lane FROM ${table} WHERE id=?`).pluck().get(id);
      for (const row of jobs.filter((item) => item.expected)) assert.equal(lane('job', row.id), row.expected, row.id);
      for (const row of customers.filter((item) => item.expected)) assert.equal(lane('customer', row.id), row.expected, row.id);
      assert.deepEqual(db.prepare('SELECT name FROM job_lane').pluck().all().sort(), [...jobLanes].sort());
      assert.deepEqual(db.prepare('SELECT name FROM customer_lane').pluck().all().sort(), [...customerLanes].sort());
      assert.deepEqual(db.pragma('foreign_key_check'), []);
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      withDatabase(fresh, (created) => {
        for (const table of ['job', 'customer', 'comment', 'calendar', 'filesys']) assert.deepEqual(shape(db, table), shape(created, table), table);
      });
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='IDX_job_assignee_due'").get());
      assert.throws(() => db.exec("UPDATE job SET lane='unknown' WHERE id='blank-active'"), /FOREIGN KEY/);
      assert.throws(() => db.exec("UPDATE customer SET lane='archived' WHERE id='parent'"), /FOREIGN KEY/);
      assert.throws(() => db.exec("DELETE FROM job_lane WHERE name='active'"), /FOREIGN KEY/);
      assert.throws(() => db.exec("UPDATE job SET customerSlug='' WHERE id='blank-active'"), /CHECK/);
      assert.throws(() => db.exec("UPDATE comment SET jobSlug='missing' WHERE id='note'"), /FOREIGN KEY/);
    });
    const upgraded = withDatabase(file, everything);
    await migrate(file);
    assert.deepEqual(withDatabase(file, everything), upgraded);
    await prepareDatabase(file);
    assert.equal(fs.readdirSync(backups).length, 1);
    assert.deepEqual((await audit(file)).brokenRelationships, []);
  });

const ambiguous = [
  ["job SET lane='active',isComplete=1 WHERE id='blank-active'", 'blank-active', /statuses disagree/],
  ["job SET isActive=2 WHERE id='blank-active'", 'blank-active', /true or false/],
  ["job SET lane='active',isComplete=1,deletedDate='2026-01-01' WHERE id='blank-active'", 'blank-active', /statuses disagree/],
  ["customer SET isLead=1,isComplete=1 WHERE id='parent'", 'parent', /both lead and completed/],
  ["customer SET level='gold' WHERE id='parent'", 'parent', /lane or level/],
  ["customer SET lane='lead' WHERE id='parent'", 'parent', /lane or level/],
];
for (const release of Object.keys(releases))
  test(`${release}: an ambiguous status stops every pending upgrade without changing anything`, async (t) => {
    const template = await released(release);
    for (const [change, id, rule] of ambiguous)
      await t.test(change, async () => {
        const file = location();
        fs.copyFileSync(template, file);
        withDatabase(file, (db) => db.exec('UPDATE ' + change));
        assert.ok((await audit(file)).conflicts.some((row) => row.id === id && rule.test(row.rule)));
        const untouched = withDatabase(file, everything);
        await assert.rejects(migrate(file), (error) => rule.test(error.message) && error.message.includes(id) && /without changing data/.test(error.message));
        assert.deepEqual(withDatabase(file, everything), untouched);
      });
  });

test('the upgrade refuses to run with key enforcement on and cannot be reverted', async () => {
  const file = await released('before-lifecycle');
  const db = await new DataSource({ type: 'better-sqlite3', database: file, entities: [] }).initialize();
  try {
    const migration = new (migrations.at(-1))();
    const runner = db.createQueryRunner();
    await assert.rejects(migration.up(runner), /migration runner/);
    await assert.rejects(migration.down(runner), /backup/);
  } finally { await db.destroy(); }
});

test('the audit reports a lane that no lookup row allows', async () => {
  const file = await released('before-lifecycle');
  await migrate(file);
  withDatabase(file, (db) => {
    db.pragma('foreign_keys = OFF');
    db.exec("UPDATE job SET lane='unknown' WHERE id='blank-active'");
  });
  const report = await audit(file);
  assert.deepEqual(report.brokenRelationships, [{ table: 'job', id: 'blank-active', rule: 'lane references job_lane' }]);
  assert.deepEqual(report.conflicts, []);
});

/** Accepts a data directory and port; starts the compiled application and resolves with it once ready or once it has exited. */
async function application(directory, port) {
  const child = spawn(process.execPath, ['dist/api/apps/api/src/main.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, MGMT_DATA_DIR: directory, MGMT_PORT: String(port), MGMT_ORIGIN: `http://localhost:${port}` },
    windowsHide: true,
  });
  let logs = '', exited = false;
  child.stdout.on('data', (data) => (logs += data));
  child.stderr.on('data', (data) => (logs += data));
  // 'close' follows the last output, unlike 'exit'.
  const closed = new Promise((resolve) => child.once('close', (code) => { exited = true; resolve(code); }));
  for (let i = 0; i < 300 && !exited && !logs.includes('First-run setup code:'); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  return {
    logs: () => logs,
    exited: () => exited,
    closed,
    /** Accepts no input; stops the application and waits for it to release the database. */
    async stop() { if (!exited) child.kill(); await closed; },
  };
}

test('the application upgrades an old database and reports one status everywhere', async () => {
  const file = await released('before-lifecycle');
  const server = await application(path.dirname(file), 39651);
  try {
    assert.equal(server.exited(), false, server.logs());
    const origin = 'http://localhost:39651';
    let cookie = '', token = '';
    const call = async (method, url, body) => {
      const response = await fetch(origin + '/api' + url, {
        method,
        headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.ok(response.ok, `${method} ${url}: ${await response.clone().text()}`);
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return response.json();
    };
    token = (await call('POST', '/setup', { code: server.logs().match(/First-run setup code: (\w+)/)[1], username: 'Upgrade Admin', email: 'upgrade@example.test', password: 'Testing-Original-2026!' })).data.token;
    let job = (await call('GET', '/customers/jobs/blank-active')).detailData;
    assert.equal(job.lane, 'active');
    assert.equal('isActive' in job, false);
    assert.ok((await call('GET', '/jobs?lane=active&limit=100')).listData.some((row) => row.jobSlug === job.jobSlug));
    job = (await call('PUT', '/customers/jobs/blank-active', { ...job, taskList: job.taskList.map((task) => ({ ...task, done: true })) })).data;
    job = (await call('PUT', '/customers/jobs/blank-active', { name: 'Renamed', version: job.version })).data;
    assert.equal(job.lane, 'active');
    assert.equal(job.taskList[0].done, true);
    assert.equal((await call('GET', '/jobs/blank-active/history')).total, 0, 'An edit must not record a status change');
    // Before the upgrade this job rejected checklist edits from the board because of its leftover Active flag.
    const old = (await call('GET', '/customers/jobs/old-created')).detailData;
    assert.equal(old.lane, 'planned');
    const edited = (await call('PUT', '/customers/jobs/old-created', { ...old, taskList: old.taskList.map((task) => ({ ...task, done: true })) })).data;
    assert.equal(edited.lane, 'planned');
    assert.equal(edited.taskList[0].done, true);
    assert.equal((await call('GET', '/jobs/old-created/history')).total, 0);
    assert.ok(fs.readdirSync(path.join(path.dirname(file), '.ppm-workflow-backups'))[0].startsWith('before-lifecycle-'));
  } finally { await server.stop(); }
});

test('the application will not start over an ambiguous status and says which record', async () => {
  const file = await released('before-lifecycle');
  withDatabase(file, (db) => db.exec("UPDATE customer SET isLead=1,isComplete=1 WHERE id='parent'"));
  const server = await application(path.dirname(file), 39652);
  try {
    assert.equal(server.exited(), true, server.logs());
    assert.notEqual(await server.closed, 0);
    assert.match(server.logs(), /both lead and completed\): parent/);
  } finally { await server.stop(); }
});
