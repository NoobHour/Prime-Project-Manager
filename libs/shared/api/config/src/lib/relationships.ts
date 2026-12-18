// The foreign key migration and tools/audit-workflows.cjs both read this module.
// The audit runs before a build through Node's type stripping, so use only erasable syntax and no imports.

type Relationship = {
  table: string;
  columns: string[];
  parent: string;
  key: string[];
  /** Stored values meaning "no parent". A generated column exposes them to SQLite as NULL. */
  none?: string[];
  cascade?: boolean;
};

/** Accepts a table and user column; returns its optional reference to a user. */
const optionalUser = (table: string, column: string): Relationship => ({ table, columns: [column], parent: 'user', key: ['id'], none: [''] });
/** Accepts a table with a required user or job column; returns that reference. */
const required = (table: string, column: string, parent: string, key: string): Relationship => ({ table, columns: [column], parent, key: [key] });
/** Accepts a customer resource; returns its customer, job and author references. */
const resource = (table: string, none = ['']): Relationship[] => [
  { table, columns: ['customerSlug'], parent: 'customer', key: ['slug'], none },
  // Pairing the job with its customer rejects a row that names another customer's job.
  { table, columns: ['jobSlug', 'customerSlug'], parent: 'job', key: ['jobSlug', 'customerSlug'], none: [''] },
  optionalUser(table, 'authorId'),
];

// The foreign key migration builds from this list on every old database, so a later key must not be added here.
export const relationships: Relationship[] = [
  optionalUser('customer', 'authorId'),
  { table: 'job', columns: ['customerSlug'], parent: 'customer', key: ['slug'], none: [''] },
  optionalUser('job', 'assigneeId'),
  ...resource('comment', ['', '__team__']),
  ...resource('calendar'),
  ...resource('filesys'),
  { ...required('file_content', 'fileId', 'filesys', 'id'), cascade: true },
  required('saved_view', 'userId', 'user', 'id'),
  required('job_follow', 'userId', 'user', 'id'),
  required('job_follow', 'jobSlug', 'job', 'jobSlug'),
  required('update_read', 'userId', 'user', 'id'),
  required('update_read', 'jobSlug', 'job', 'jobSlug'),
  required('work_event', 'jobSlug', 'job', 'jobSlug'),
  required('work_event', 'actorId', 'user', 'id'),
  optionalUser('work_event', 'recipientId'),
  { table: 'work_event', columns: ['messageId'], parent: 'comment', key: ['id'], none: [''] },
];

// A CHECK passes when it evaluates to NULL, and an FK skips NULL, so these also reject NULL scope values.
const scoped = "COALESCE(customerSlug,'')<>'' OR (customerSlug IS NOT NULL AND COALESCE(jobSlug,'')<>'')";
export const checks = [
  { table: 'job', rule: 'customer matches work kind', sql: "CASE workKind WHEN 'customer' THEN COALESCE(customerSlug,'')<>'' WHEN 'internal' THEN customerSlug IS NOT NULL AND customerSlug='' ELSE 0 END" },
  ...['comment', 'calendar', 'filesys'].map((table) => ({ table, rule: 'has a customer, job or team board', sql: scoped })),
];

const identities: Record<string, string> = {
  job: 't.jobSlug',
  file_content: 't.fileId',
  job_follow: "t.userId||'/'||t.jobSlug",
  update_read: "t.userId||'/'||t.jobSlug",
  work_event: 't.sequence',
};
// Columns that earlier upgrades add, with the value those upgrades give existing rows.
const added: Record<string, string> = { workKind: "'customer'" };

/** Accepts each table's column names, from any schema version, and any later relationships; returns queries listing rows that break one. */
export function violationQueries(schema: Map<string, string[]>, later: Relationship[] = []) {
  /** Accepts a table and column; returns its SQL value, substituting the upgrade default when absent. */
  const value = (table: string, column: string) =>
    schema.get(table)?.includes(column) ? `t."${column}"` : (added[column] ?? "''");
  /** Accepts a table; returns SQL identifying its rows, using rowid for tables without an ID. */
  const identity = (table: string) => identities[table] ?? (schema.get(table)?.includes('id') ? 't.id' : 't.rowid');
  const queries: { table: string; rule: string; sql: string }[] = [];
  for (const { table, columns, parent, key, none } of [...relationships, ...later]) {
    if (!schema.has(table)) continue;
    const values = columns.map((column) => value(table, column));
    const present = none ? ` AND ${values[0]} NOT IN (${none.map((item) => `'${item}'`).join(',')})` : '';
    const found = schema.has(parent)
      ? `EXISTS (SELECT 1 FROM "${parent}" p WHERE ${key.map((column, i) => `p."${column}"=${values[i]}`).join(' AND ')})`
      : '0';
    queries.push({
      table,
      rule: `${columns.join('+')} references ${parent}`,
      sql: `SELECT ${identity(table)} AS id FROM "${table}" t WHERE ${values[0]} IS NOT NULL${present} AND NOT ${found}`,
    });
  }
  for (const { table, rule, sql } of checks) {
    if (!schema.has(table)) continue;
    const condition = sql.replace(/\b(customerSlug|jobSlug|workKind)\b/g, (column) => value(table, column));
    queries.push({ table, rule, sql: `SELECT ${identity(table)} AS id FROM "${table}" t WHERE NOT (${condition})` });
  }
  return queries;
}
