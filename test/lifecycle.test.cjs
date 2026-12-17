const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { audit } = require('../tools/audit-workflows.cjs');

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
const jobs = [];
for (const lane of ['', 'planned', 'active', 'complete', 'archived', 'unknown'])
  for (const isActive of [0, 1]) for (const isComplete of [0, 1]) for (const isArchived of [0, 1]) {
    const implied = isArchived ? 'archived' : isComplete ? 'complete' : isActive ? 'active' : 'planned';
    const clear = isActive + isComplete + isArchived <= 1 && (lane === '' || lane === implied);
    jobs.push({ id: `job-${jobs.length}`, lane, isActive, isComplete, isArchived, deleted: jobs.length % 2, expected: clear ? implied : null });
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
