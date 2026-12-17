import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, parse, resolve } from 'node:path';
import { DataSource } from 'typeorm';
import Database = require('better-sqlite3');

const backups = '.ppm-workflow-backups';

/** Accepts the database path; backs up the data directory before a one-way upgrade and reports whether the schema must be created. Runs before the application connects. */
export async function prepareDatabase(location: string) {
  if (!existsSync(location)) return { isNew: true };
  const { isNew, upgrade } = inspect(location);
  if (upgrade) await backUp(location, upgrade);
  return { isNew };
}

/** Accepts an unconnected data source; connects it, creating a new database's tables before migrating them. */
export async function connectDatabase(source: DataSource) {
  const { synchronize } = source.options;
  // TypeORM's own startup migrates before it synchronizes, so migrations would find no tables in a new database.
  source.setOptions({ synchronize: false, migrationsRun: false });
  await source.initialize();
  try {
    if (synchronize) await source.synchronize();
    await source.runMigrations();
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}

/** Accepts an existing database; returns whether it has no tables and which backup it needs, leaving no connection open. */
function inspect(location: string) {
  // Opening normally lets SQLite recover an interrupted write before anything copies the file.
  const db = new Database(location);
  try {
    const tables = new Set(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .pluck()
        .all() as string[],
    );
    let upgrade = '';
    if (tables.has('job') && !tables.has('workspace_settings')) {
      const columns = db.pragma('table_info(job)') as { name: string }[];
      if (!columns.some((column) => column.name === 'workKind'))
        upgrade = 'before-workflows';
    }
    if (!upgrade && tables.has('filesys')) {
      const columns = db.pragma('table_info(filesys)') as { name: string }[];
      if (columns.some((column) => column.name === 'content'))
        upgrade = 'before-file-content';
    }
    if (!upgrade && tables.has('job')) {
      if (!(db.pragma('foreign_key_list(job)') as unknown[]).length)
        upgrade = 'before-foreign-keys';
    }
    if (!upgrade && tables.has('job')) {
      const columns = db.pragma('table_info(job)') as { name: string }[];
      if (columns.some((column) => column.name === 'isActive'))
        upgrade = 'before-lifecycle';
    }
    // A failed first start can leave an empty file; that is still a new database.
    return { isNew: tables.size === 0, upgrade };
  } finally {
    db.close();
  }
}

/** Accepts a closed database and label; publishes one complete copy of the data directory per database state. */
async function backUp(location: string, label: string) {
  const directory = dirname(resolve(location));
  if (directory === parse(directory).root)
    throw new Error(
      'Move the database into a dedicated data directory before upgrading.',
    );
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(location)) hash.update(bytes);
  // Naming by content stops a restart loop from filling the disk with identical backups.
  const target = join(
    directory,
    backups,
    `${label}-${hash.digest('hex').slice(0, 16)}`,
  );
  if (existsSync(target)) return;
  const partial = target + '.partial';
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  try {
    // Keep backups inside the writable data mount, excluding older backups from each copy.
    for (const name of readdirSync(directory))
      if (name !== backups)
        cpSync(join(directory, name), join(partial, name), { recursive: true });
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}
