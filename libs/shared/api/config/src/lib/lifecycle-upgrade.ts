// The lifecycle migration and tools/audit-workflows.cjs both read this module.
// Treat it as released migration code: a later status needs its own migration, not an edit here.
// The audit runs before a build through Node's type stripping, so use only erasable syntax and no imports.

type Lifecycle = {
  table: string;
  /** The column identifying a record in reports and URLs. */
  key: string;
  lookup: string;
  lanes: string[];
  initial: string;
  /** Columns that duplicate the lane until the upgrade drops them. */
  retired: string[];
  /** SQL yielding the single lane for a row without conflicts. Braces name that row's columns. */
  stage: string;
  conflicts: { rule: string; sql: string }[];
};

const jobStage = "CASE WHEN {isArchived} THEN 'archived' WHEN {isComplete} THEN 'complete' WHEN {isActive} THEN 'active' ELSE 'planned' END";

export const lifecycles: Lifecycle[] = [
  {
    table: 'job',
    key: 'jobSlug',
    lookup: 'job_lane',
    lanes: ['planned', 'active', 'complete', 'archived'],
    initial: 'planned',
    retired: ['isActive', 'isComplete', 'isArchived'],
    stage: jobStage,
    conflicts: [
      { rule: 'status flag is not true or false', sql: '{isActive} NOT IN (0,1) OR {isComplete} NOT IN (0,1) OR {isArchived} NOT IN (0,1)' },
      { rule: 'statuses disagree', sql: `{isActive}+{isComplete}+{isArchived}>1 OR ({lane}<>'' AND {lane}<>${jobStage})` },
    ],
  },
  {
    // Archival is not a customer lane, so restoring a customer returns it to the stage it had.
    table: 'customer',
    key: 'slug',
    lookup: 'customer_lane',
    lanes: ['lead', 'active', 'complete'],
    initial: 'active',
    retired: ['isLead', 'isActive', 'isComplete', 'level'],
    // The old editor ticked Active by default, so it yields to Lead or Completed.
    stage: "CASE WHEN {isLead} THEN 'lead' WHEN {isComplete} THEN 'complete' ELSE 'active' END",
    conflicts: [
      { rule: 'status flag is not true or false', sql: '{isLead} NOT IN (0,1) OR {isActive} NOT IN (0,1) OR {isComplete} NOT IN (0,1)' },
      { rule: 'both lead and completed', sql: '{isLead}=1 AND {isComplete}=1' },
      { rule: 'unused lane or level has a value', sql: "{lane}<>'' OR {level}<>''" },
    ],
  },
];

// Kept out of relationships.ts, which the older foreign key migration enforces before these lookup tables exist.
export const laneReferences = lifecycles.map(({ table, lookup }) => ({ table, columns: ['lane'], parent: lookup, key: ['name'] }));

/** Accepts SQL with braced columns, its table and that table's columns; returns SQL treating absent or NULL values as unset. */
export function bind(sql: string, table: string, columns: string[]) {
  return sql.replace(/\{(\w+)\}/g, (_, column: string) => {
    const unset = column === 'lane' || column === 'level' ? "''" : '0';
    return columns.includes(column) ? `COALESCE("${table}"."${column}",${unset})` : unset;
  });
}

/** Accepts each table's column names; returns queries listing rows, soft-deleted or not, whose status needs a person's choice. */
export function conflictQueries(schema: Map<string, string[]>) {
  return lifecycles.flatMap(({ table, key, retired, conflicts }) => {
    const columns = schema.get(table) ?? [];
    if (!retired.some((column) => columns.includes(column))) return [];
    const stored = ['lane', ...retired].filter((column) => columns.includes(column));
    const deleted = columns.includes('deletedDate') ? '"deletedDate" IS NOT NULL' : '0';
    const selected = [`"${key}" AS id`, `${deleted} AS deleted`, ...stored.map((column) => `"${column}"`)].join(',');
    return conflicts.map(({ rule, sql }) => ({
      table,
      rule,
      sql: `SELECT ${selected} FROM "${table}" WHERE ${bind(sql, table, columns)}`,
    }));
  });
}
