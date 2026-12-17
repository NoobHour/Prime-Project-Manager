const fs = require('node:fs');
const initSql = require('sql.js');
// Node strips this module's types, so the audit runs before a build with the same rules as the migration.
const { violationQueries } = require('../libs/shared/api/config/src/lib/relationships.ts');
const { conflictQueries, laneReferences } = require('../libs/shared/api/config/src/lib/lifecycle-upgrade.ts');

/** Accepts a database filename; returns a read-only report of lifecycle conflicts and every broken relationship. */
async function audit(filename) {
  const journal = filename + '-journal';
  if (fs.existsSync(journal) && fs.statSync(journal).size)
    throw new Error('This database has an unfinished journal. Let the matching application version recover a copy before auditing it.');
  const SQL = await initSql();
  // sql.js reads a detached byte copy. This command never saves or changes the source database.
  const db = new SQL.Database(fs.readFileSync(filename));
  try {
    const conflicts = [], brokenRelationships = [];
    const schema = new Map();
    for (const [table] of db.exec("SELECT name FROM sqlite_master WHERE type='table'")[0].values)
      schema.set(table, db.exec(`PRAGMA table_info("${table}")`)[0]?.values.map((row) => row[1]) || []);
    // Soft-deleted rows count too: the upgrade must convert them, and they still hold references.
    for (const { table, rule, sql } of conflictQueries(schema)) {
      const found = db.exec(sql)[0];
      for (const [id, deleted, ...stored] of found?.values || [])
        conflicts.push({ table, id, rule, deleted: !!deleted, stored: Object.fromEntries(found.columns.slice(2).map((column, index) => [column, stored[index]])) });
    }
    for (const { table, rule, sql } of violationQueries(schema, laneReferences.filter((key) => schema.has(key.parent))))
      for (const [id] of db.exec(sql)[0]?.values || []) brokenRelationships.push({ table, id, rule });
    const active = schema.get('job')?.includes('deletedDate') ? ' WHERE deletedDate IS NULL' : '';
    const jobs = schema.has('job') ? db.exec('SELECT count(*) FROM job' + active)[0].values[0][0] : 0;
    return { jobs, conflicts, brokenRelationships };
  } finally { db.close(); }
}

module.exports = { audit };
if (require.main === module) {
  if (process.argv.length !== 3) throw new Error('Usage: node tools/audit-workflows.cjs <stopped-workspace-database.sqlite>');
  audit(process.argv[2]).then(
    /** Accepts an audit report; prints reviewable JSON and signals records requiring manual review. */
    (report) => { process.stdout.write(JSON.stringify(report, null, 2) + '\n'); process.exitCode = report.conflicts.length || report.brokenRelationships.length ? 2 : 0; },
    /** Accepts an inspection failure; prints its cause and returns a failed command status. */
    (error) => { process.stderr.write(error.message + '\n'); process.exitCode = 1; },
  );
}
