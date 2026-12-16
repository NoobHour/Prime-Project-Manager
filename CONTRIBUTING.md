# Contributing

Use Node 24.11 or later in the 24 LTS line and pnpm 11.25.0. Install from the frozen lockfile, build with `pnpm build`, and run `pnpm test`. Use the separate seeded demo to exercise UI changes.

Keep changes in the existing Angular/Nest feature modules and preserve the original theme unless a design change is part of the issue. Document function inputs/outputs and important authorization or transaction invariants. Add regression tests for security, persisted behavior and migrations. Include a screenshot for visible UI changes.

Never commit a database, session key, real customer upload, `.env`, credentials, local logs or a source backup. Use fictional `.example.test` addresses in fixtures. Schema changes require an explicit migration and a preservation test; do not turn on synchronization for existing databases.

All database operations share one SQLite connection behind a lock. Inside a transaction callback, use only the supplied `manager`; root repositories deliberately throw there. Do slow work such as password hashing before opening a transaction. TypeORM is pinned exactly because the isolation in `sqlite-transactions.ts` extends its SQLite query runner; run the transaction tests when changing that version.

Relationships are declared once in `libs/shared/api/config/src/lib/relationships.ts`, which the audit loads without a build, so keep it import-free. The foreign key migration has already run on existing databases: a new or changed relationship needs its own migration as well. On tables with foreign keys:

- Add columns with plain `ALTER TABLE ... ADD COLUMN`. TypeORM's `addColumn` rebuilds the table and fails on generated columns.
- TypeORM suspends key enforcement during every migration. A migration that changes related rows or tables must end with `PRAGMA foreign_key_check` and throw if it returns rows.
- Name the columns in raw queries instead of selecting `*`, which would expose the generated `...Ref` columns.
- Never enable `migrationsRun`: `connectDatabase` creates a new database's tables before migrating them.

A pull request should state the problem, the resulting behavior and the checks run. CI must pass before merging.
