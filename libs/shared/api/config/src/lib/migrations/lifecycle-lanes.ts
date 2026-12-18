import { MigrationInterface, QueryRunner } from 'typeorm';
import { bind, conflictQueries, lifecycles } from '../lifecycle-upgrade';

/** Makes one keyed lane each record's only status, refusing rather than guessing between statuses that disagree. */
export class LifecycleLanes1797500000000 implements MigrationInterface {
  name = 'LifecycleLanes1797500000000';
  /** Accepts a transactional runner with enforcement off; lists ambiguous rows, or converts and rechecks both tables. */
  async up(runner: QueryRunner) {
    // SQLite refuses to add a referencing column with a default while enforcement is on.
    const [{ foreign_keys }] = await runner.query('PRAGMA foreign_keys');
    if (foreign_keys) throw new Error('Run the status upgrade through the migration runner, which suspends enforcement.');
    if ((await runner.query('PRAGMA foreign_key_list(job)')).some((key: { table: string }) => key.table === 'job_lane')) return;

    const schema = new Map<string, string[]>();
    for (const { table } of lifecycles)
      schema.set(table, (await runner.query(`PRAGMA table_info("${table}")`)).map((column: { name: string }) => column.name));
    await refuseConflicts(runner, schema);

    for (const { table, lookup, lanes, initial, retired, stage } of lifecycles) {
      const columns = schema.get(table)!;
      const dropped = retired.filter((column) => columns.includes(column));
      await runner.query(`CREATE TABLE "${lookup}" ("name" text PRIMARY KEY NOT NULL)`);
      for (const lane of lanes) await runner.query(`INSERT INTO "${lookup}"("name") VALUES(?)`, [lane]);
      // SQLite cannot add a key to an existing column, and rebuilding these parent tables would risk their dependants.
      await runner.query(`ALTER TABLE "${table}" ADD COLUMN "laneNext" text NOT NULL DEFAULT '${initial}' REFERENCES "${lookup}"("name")`);
      // A new database's lane has neither old flags to reconcile nor, until now, a key.
      await runner.query(`UPDATE "${table}" SET "laneNext"=${dropped.length ? bind(stage, table, columns) : '"lane"'}`);
      await runner.query(`ALTER TABLE "${table}" DROP COLUMN "lane"`);
      await runner.query(`ALTER TABLE "${table}" RENAME COLUMN "laneNext" TO "lane"`);
      for (const column of dropped) await runner.query(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
    }
    if ((await runner.query('PRAGMA foreign_key_check')).length)
      throw new Error('Status verification failed; the upgrade was rolled back.');
  }
  /** Accepts a rollback runner; refuses to recreate contradictory columns and directs recovery to the automatic backup. */
  async down(_runner: QueryRunner) {
    throw new Error('Restore a verified backup to roll back status lanes.');
  }
}

/** Accepts a runner and both tables' columns; throws a list of every ambiguous status without changing any row. */
async function refuseConflicts(runner: QueryRunner, schema: Map<string, string[]>) {
  const lines: string[] = [];
  const records = new Set<string>();
  for (const { table, rule, sql } of conflictQueries(schema)) {
    const rows: { id: string }[] = await runner.query(sql);
    if (!rows.length) continue;
    for (const { id } of rows) records.add(`${table}/${id}`);
    const more = rows.length > 10 ? ` and ${rows.length - 10} more` : '';
    lines.push(`  ${table} (${rule}): ${rows.slice(0, 10).map((row) => row.id).join(', ')}${more}`);
  }
  if (records.size)
    throw new Error(
      `The upgrade stopped without changing data: ${records.size} record(s) need a status chosen.\n${lines.join('\n')}\n` +
      'Run tools/audit-workflows.cjs on a copy of the database for the full list. See "Repair conflicting statuses" in docs/WORKSPACE-WORKFLOWS.md.',
    );
}
