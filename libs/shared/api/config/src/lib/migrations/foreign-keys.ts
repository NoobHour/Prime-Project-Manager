import { MigrationInterface, QueryRunner } from 'typeorm';
import { checks, relationships, violationQueries } from '../relationships';

/** Accepts a relationship; returns the column carrying its key, which is generated where a stored value means "none". */
const carrier = (column: string, none?: string[]) => (none ? `${column}Ref` : column);

/** Rebuilds related tables with enforced foreign keys, refusing rather than repairing rows that break them. */
export class ForeignKeys1793000000000 implements MigrationInterface {
  name = 'ForeignKeys1793000000000';
  /** Accepts a transactional runner with enforcement off; lists broken rows or rebuilds and rechecks every related table. */
  async up(runner: QueryRunner) {
    // Dropping a parent with enforcement on would cascade into file bytes. TypeORM turns it off around migrations.
    const [{ foreign_keys }] = await runner.query('PRAGMA foreign_keys');
    if (foreign_keys) throw new Error('Run the foreign key upgrade through the migration runner, which suspends enforcement.');
    if ((await runner.query('PRAGMA foreign_key_list(job)')).length) return;
    await refuseBrokenRows(runner);

    const tables = [...new Set(relationships.flatMap(({ table, parent }) => [parent, table]))]
      .filter((table) => table !== 'user');
    const [counter] = await runner.query("SELECT seq FROM sqlite_sequence WHERE name='work_event'");
    for (const table of tables) await rebuild(runner, table);
    // New databases created by earlier versions never received this index, because they were migrated before their tables existed.
    await runner.query('CREATE INDEX IF NOT EXISTS IDX_calendar_range ON calendar(start,end)');
    if (counter) {
      // Reusing a deleted event's sequence would hide the new event behind existing read markers.
      await runner.query("DELETE FROM sqlite_sequence WHERE name='work_event'");
      await runner.query("INSERT INTO sqlite_sequence(name,seq) VALUES('work_event',?)", [counter.seq]);
    }
    // SQLite doesn't check keys while enforcement is off, so nothing commits until this passes.
    if ((await runner.query('PRAGMA foreign_key_check')).length)
      throw new Error('Foreign key verification failed; the upgrade was rolled back.');
  }
  /** Accepts a rollback runner; refuses to discard constraints and directs recovery to the automatic backup. */
  async down(_runner: QueryRunner) {
    throw new Error('Restore a verified backup to roll back foreign keys.');
  }
}

/** Accepts a runner; throws a list of every kind of broken relationship without changing any row. */
async function refuseBrokenRows(runner: QueryRunner) {
  const schema = new Map<string, string[]>();
  const tables: { name: string }[] = await runner.query("SELECT name FROM sqlite_master WHERE type='table'");
  for (const { name } of tables)
    schema.set(name, (await runner.query(`PRAGMA table_info("${name}")`)).map((column: { name: string }) => column.name));
  let total = 0;
  const lines: string[] = [];
  for (const { table, rule, sql } of violationQueries(schema)) {
    const rows: { id: string }[] = await runner.query(sql);
    if (!rows.length) continue;
    total += rows.length;
    const more = rows.length > 10 ? ` and ${rows.length - 10} more` : '';
    lines.push(`  ${table} (${rule}): ${rows.slice(0, 10).map((row) => row.id).join(', ')}${more}`);
  }
  if (total)
    throw new Error(
      `The upgrade stopped without changing data: ${total} broken relationship(s) need repair.\n${lines.join('\n')}\n` +
      'Run tools/audit-workflows.cjs on a copy of the database for the full list. See "Repair broken relationships" in docs/WORKSPACE-WORKFLOWS.md.',
    );
}

/** Accepts a runner and table; replaces the table with a constrained copy, keeping its columns, rows, indexes and triggers. */
async function rebuild(runner: QueryRunner, table: string) {
  const references = relationships.filter((reference) => reference.table === table);
  const columns = (await runner.query(`PRAGMA table_info("${table}")`))
    .map((column: { name: string }) => `"${column.name}"`)
    .join(',');
  const attached: { sql: string }[] = await runner.query(
    "SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL",
    [table],
  );
  // Adding these to the old table first lets SQLite place them in the definition that is copied below.
  for (const { columns: [column], none } of references) {
    if (!none) continue;
    const value = none.reduce((inner, item) => `NULLIF(${inner},'${item}')`, `"${column}"`);
    await runner.query(`ALTER TABLE "${table}" ADD COLUMN "${carrier(column, none)}" text GENERATED ALWAYS AS (${value}) VIRTUAL`);
  }
  const constraints = [
    // SQLite requires a unique index matching a composite key's parent columns exactly.
    ...(table === 'job' ? ['UNIQUE("jobSlug","customerSlug")'] : []),
    ...checks.filter((check) => check.table === table).map(({ sql }) => `CHECK(${sql})`),
    ...references.map(({ columns: [column, ...others], parent, key, none, cascade }) => {
      const from = [carrier(column, none), ...others].map((name) => `"${name}"`).join(',');
      const to = key.map((name) => `"${name}"`).join(',');
      return `FOREIGN KEY(${from}) REFERENCES "${parent}"(${to})${cascade ? ' ON DELETE CASCADE' : ''}`;
    }),
  ];
  const [{ sql }] = await runner.query("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", [table]);
  // Reusing the stored definition keeps columns that differ between installations.
  const definition: string = sql.replace(/^CREATE TABLE\s+("[^"]+"|[^\s(]+)/i, `CREATE TABLE "new_${table}"`);
  const end = definition.lastIndexOf(')');
  await runner.query(`${definition.slice(0, end)},${constraints.join(',')}${definition.slice(end)}`);

  const copy = `INSERT INTO "new_${table}"(${columns}) SELECT ${columns} FROM "${table}"`;
  if (table === 'file_content') {
    // As in the content upgrade, releasing each original lets the next copy reuse its pages.
    const files: { fileId: string }[] = await runner.query('SELECT fileId FROM file_content ORDER BY rowid');
    for (const { fileId } of files) {
      await runner.query(`${copy} WHERE fileId=?`, [fileId]);
      await runner.query('DELETE FROM file_content WHERE fileId=?', [fileId]);
    }
  } else await runner.query(`${copy} ORDER BY rowid`);
  await runner.query(`DROP TABLE "${table}"`);
  await runner.query(`ALTER TABLE "new_${table}" RENAME TO "${table}"`);
  for (const item of attached) await runner.query(item.sql);
}
