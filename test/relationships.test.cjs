const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { audit } = require('../tools/audit-workflows.cjs');

const schema = `
  CREATE TABLE user(id text);
  CREATE TABLE customer(id text, slug text, authorId text);
  CREATE TABLE job(jobSlug text, customerSlug text, workKind text, assigneeId text, lane text, isActive integer, isComplete integer, isArchived integer, deletedDate text);
  CREATE TABLE comment(id text, customerSlug text, jobSlug text, authorId text, deletedDate text);
  CREATE TABLE calendar(id text, customerSlug text, jobSlug text, authorId text);
  CREATE TABLE filesys(id text, customerSlug text, jobSlug text, authorId text);
  CREATE TABLE file_content(fileId text);
  CREATE TABLE saved_view(id text, userId text);
  CREATE TABLE job_follow(userId text, jobSlug text);
  CREATE TABLE update_read(userId text, jobSlug text);
  CREATE TABLE work_event(sequence integer, jobSlug text, actorId text, recipientId text, messageId text);
  INSERT INTO user VALUES('u');
  INSERT INTO customer VALUES('c1','c','u'),('c2','other','');
  INSERT INTO job VALUES('j','c','customer','u','planned',0,0,0,NULL),('i','','internal','','planned',0,0,0,NULL);
  INSERT INTO comment VALUES('m','c','j','u',NULL),('team','__team__','','u',NULL),('internal','','i','',NULL);
  INSERT INTO calendar VALUES('e','c','','u'),('ei','','i','u');
  INSERT INTO filesys VALUES('f','c','j','u');
  INSERT INTO file_content VALUES('f');
  INSERT INTO saved_view VALUES('v','u');
  INSERT INTO job_follow VALUES('u','j');
  INSERT INTO update_read VALUES('u','i');
  INSERT INTO work_event VALUES(1,'j','u','',''),(2,'j','u','u','m');`;

/** Accepts SQL to run after the valid fixture; returns the audit report of that database. */
async function report(change = '', setup = schema) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-relationships-'));
  try {
    const location = path.join(root, 'prime.sqlite');
    const db = new Database(location);
    db.exec(setup + ';' + change);
    db.close();
    return await audit(location);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('the audit accepts every valid relationship shape', async () => {
  assert.deepEqual((await report()).brokenRelationships, []);
});

test('the audit reports every relationship and scope rule', async (t) => {
  const cases = [
    ["customer SET authorId='x' WHERE slug='c'", 'customer', 'c1', 'authorId references user'],
    ["job SET customerSlug='x' WHERE jobSlug='j'", 'job', 'j', 'customerSlug references customer'],
    ["job SET assigneeId='x' WHERE jobSlug='j'", 'job', 'j', 'assigneeId references user'],
    ["job SET customerSlug='' WHERE jobSlug='j'", 'job', 'j', 'customer matches work kind'],
    ["job SET customerSlug='c' WHERE jobSlug='i'", 'job', 'i', 'customer matches work kind'],
    ["job SET customerSlug=NULL WHERE jobSlug='i'", 'job', 'i', 'customer matches work kind'],
    ["job SET workKind='other' WHERE jobSlug='j'", 'job', 'j', 'customer matches work kind'],
    ...[['comment', 'm'], ['calendar', 'e'], ['filesys', 'f']].flatMap(([table, id]) => [
      [`${table} SET customerSlug='x',jobSlug='' WHERE id='${id}'`, table, id, 'customerSlug references customer'],
      [`${table} SET jobSlug='x' WHERE id='${id}'`, table, id, 'jobSlug+customerSlug references job'],
      [`${table} SET customerSlug='other',jobSlug='j' WHERE id='${id}'`, table, id, 'jobSlug+customerSlug references job'],
      [`${table} SET customerSlug='',jobSlug='j' WHERE id='${id}'`, table, id, 'jobSlug+customerSlug references job'],
      [`${table} SET authorId='x' WHERE id='${id}'`, table, id, 'authorId references user'],
      [`${table} SET customerSlug='',jobSlug='' WHERE id='${id}'`, table, id, 'has a customer, job or team board'],
      [`${table} SET customerSlug=NULL WHERE id='${id}'`, table, id, 'has a customer, job or team board', true],
    ]),
    ["comment SET jobSlug='j' WHERE id='team'", 'comment', 'team', 'jobSlug+customerSlug references job'],
    ["comment SET jobSlug='x',deletedDate='2026-01-01' WHERE id='m'", 'comment', 'm', 'jobSlug+customerSlug references job'],
    ["calendar SET customerSlug='__team__' WHERE id='e'", 'calendar', 'e', 'customerSlug references customer'],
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
  for (const [change, table, id, rule] of cases)
    await t.test(change, async () => {
      const found = (await report('UPDATE ' + change)).brokenRelationships;
      assert.ok(found.some((row) => row.table === table && row.id === id && row.rule === rule), JSON.stringify(found));
    });
});

test('the audit reads databases from before workflows and file content', async () => {
  const legacy = `
    CREATE TABLE customer(id text, slug text);
    CREATE TABLE job(jobSlug text, customerSlug text, lane text, isActive integer, isComplete integer, isArchived integer, deletedDate text);
    CREATE TABLE comment(id text, customerSlug text);
    INSERT INTO customer VALUES('c1','c');
    INSERT INTO job VALUES('ok','c','',0,0,0,NULL),('orphan','','',0,0,0,NULL);
    INSERT INTO comment VALUES('general','c'),('team','__team__'),('lost','gone')`;
  assert.deepEqual((await report('', legacy)).brokenRelationships, [
    { table: 'comment', id: 'lost', rule: 'customerSlug references customer' },
    { table: 'job', id: 'orphan', rule: 'customer matches work kind' },
  ]);
});
