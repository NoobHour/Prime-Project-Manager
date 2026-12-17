# Workspace workflows

## Daily work

**My work** shows assigned open jobs due soon or overdue, an unassigned queue, and shared upcoming appointments. Administrators can also view the team's queue. Appointment authorship does not imply attendance or responsibility.

An administrator must confirm an IANA timezone in **Account → Workspace settings** before workspace-relative Today, My work and Schedule become available. The suggested timezone comes from the browser. Existing appointments remain stored as instants; deadlines remain date-only values. Appointment entry rejects nonexistent daylight-saving times and asks which occurrence to use for repeated hours.

**Schedule** combines appointments and computed job deadlines. Choose a range of at most 93 days, optionally filter by customer/project or type, and use Agenda, Month, Week or Day. Results are paginated; calendar views display the current result page. Opening an appointment selects it in its owning workspace, including appointments outside the current month.

Job and customer workspaces keep their resource panels mounted. Tab selection, calendar period and list filters have shareable URLs. Editing details is a disclosure above the job resources. Changed job, discussion, calendar and file drafts are protected when leaving; pending writes block navigation. Drafts live only in the current page, not across browser sessions.

## Internal work and reuse

Create a job for an existing customer, create its customer at the same time, or explicitly choose **Internal project**. Internal projects share the same owners, deadlines, checklist, discussion, appointments and files. They are visible to authenticated staff; internal does not mean private. Existing customer jobs cannot be converted or moved between customers.

**Create → From template** opens editable examples and previews their scope, priority and checklist. An optional start date applies the template's deadline offset. **Duplicate with preview** creates fresh unchecked checklist IDs and clears owner and deadline. Choose the new relationship deliberately; messages, files and appointments are never copied.

Project labels use the same lowercase normalization as file tags, in a separate scope. Named board views belong only to the account that saved them. Search covers contact fields, job titles and file names/tags, with exact file links; it does not index attachment contents or messages.

**Updates** shows new assignments and messages/status/owner/deadline changes on followed jobs. Repeated changes are grouped, your own actions are omitted, and marking a job read advances only that job through the displayed event. History is recorded for new writes after upgrade; historical activity is not fabricated. Delivery is in-app only.

## Status and archive

Each job and customer has exactly one `lane`, which SQLite checks against a lookup table.

| Record | Lanes | Archiving |
| --- | --- | --- |
| Job | `planned`, `active`, `complete`, `archived` | Archived is a lane. Restoring returns the job to Planned. |
| Customer | `lead`, `active`, `complete` | Archived is separate. Restoring keeps the customer's stage. |

Archive a customer who has stopped using the company; there is no separate Inactive stage. Archived customers leave the Current and stage lists, search, the new-job picker, open jobs and the schedule, and cannot take new jobs. `GET /api/customers?lane=` therefore returns only current customers unless `isArchived=true` is also sent.

Archive and restore require the current version. Archiving a customer hides its jobs from active views while preserving their statuses; restore the customer before restoring a job beneath it. The global Archived view distinguishes these cases. An edit that omits `lane` keeps the stored one.

The API rejects the fields that lanes replaced: `isActive`, `isComplete` and `isArchived` on jobs, and `isLead`, `isActive`, `isComplete` and `level` on customers. A page left open across the upgrade must be reloaded before it can save. Change a customer's archive state with `DELETE /api/customers/:slug` or `POST /api/customers/:slug/restore`, each sending `version`, rather than through an edit.

## Audit before upgrading

Inspect a stopped workspace copy before upgrade:

```sh
node tools/audit-workflows.cjs /path/to/data/prime.sqlite
```

The command reads a detached database copy, prints JSON, and never saves it. It refuses a database with a leftover journal, whose file alone may contain unfinished writes; start and cleanly stop the matching application version on a copy first. Exit status 0 means no findings, 2 means review is needed, and 1 means inspection failed. Keep the report private because it contains record identifiers.

Both lists include soft-deleted rows, and either one stops the upgrade:

- `conflicts` lists statuses the upgrade will not guess between, as `{table, id, rule, deleted, stored}`. The `id` is the job or customer slug used in page addresses. See [repair conflicting statuses](#repair-conflicting-statuses).
- `brokenRelationships` lists rows naming a missing or mismatched parent, as `{table, id, rule}`. Broken customer relationships remain customer work and require data review; they are never reclassified as internal projects. See [repair broken relationships](#repair-broken-relationships).

The status upgrade converts clear rows as follows:

| Stored before | Lane after |
| --- | --- |
| Job with at most one flag, and a lane that is blank or agrees with it | That flag's lane, or Planned without one |
| Planned job with only its Active flag set | Planned |
| Completed job with Active also set | Completed |
| Archived job with Active, Completed or both also set | Archived |
| Customer marked lead, with or without active | Lead |
| Customer marked completed, with or without active | Completed |
| Any other customer, including one with Active unticked | Active |

An unticked Active is not treated as a customer who left: it was also the default whenever a request sent no value. Archive those who did leave. To review the unticked ones, run `SELECT slug,name FROM customer WHERE isActive=0 AND isLead=0 AND isComplete=0 AND isArchived=0` on a copy from before the upgrade, such as the automatic backup.

The last three job rows are what commits `9d56fe3` and `66bd464` stored in normal use: their lane is correct and the extra flags are leftovers. Any other job is a conflict.

## Upgrade and restore

1. Stop the application and copy its **entire data directory** to a protected backup location. Include the database, session key and supporting files. Confirm the copy is readable before starting the upgrade.
2. Run the status audit against a copy. Review findings before making any deliberate corrections.
3. Build and start the updated application. Before opening a database that needs the workflow, file-content, foreign key or status upgrade, startup copies runtime data into `.ppm-workflow-backups/<upgrade>-<hash>` inside the data directory, where `<upgrade>` is `before-workflows`, `before-file-content`, `before-foreign-keys` or `before-lifecycle`. When several upgrades are needed, one copy is made, named for the earliest. The hash identifies the database contents, so retrying an upgrade reuses its backup. This works inside Docker's writable data mount; the reserved backup directory itself is excluded to avoid recursively copying older backups. Startup fails if that backup cannot be made. Use a dedicated data directory, never a filesystem root. Keep your separate offline backup as well. Allow free space of two to three times the database size for the copy and the temporary journal. The file-content upgrade moves attachment bytes to their own table, verifies each one and commits only if all succeed. The foreign key upgrade rebuilds the related tables, rewriting attachments once more, and commits only if every key checks out; large databases take longer to start that one time. The status upgrade adds each keyed lane, converts it and drops the fields it replaces. All pending upgrades commit together, so if one refuses, none of them apply. Automatic backups are never deleted for you; remove old ones yourself once the upgraded data is verified.
4. Confirm the workspace timezone. Verify familiar customers/jobs, discussions and attachment downloads against the backup.
5. To roll back, stop the application, preserve the migrated data separately, and restore the full pre-upgrade backup into an empty data directory with the matching previous application version. Do not run older binaries against a migrated database. Migration rollback intentionally refuses destructive schema removal.

The automated upgrade fixture verifies IDs, versions, archived/ambiguous status, orphan boundaries, appointment timestamps, attachment bytes and repeat-safe template seeding. A separate disk fixture rehearses the directory backup and opens an independently restored copy. These checks do not replace a backup of your own workspace.

## Repair conflicting statuses

If statuses conflict, startup stops before changing the database and prints the tables and slugs. Because pending upgrades commit together, this also holds back an older database's foreign key upgrade.

1. Keep the stopped original untouched and work on a copy of the whole data directory.
2. Start the release before the status upgrade (commit `e6ae737`) on the copy. It applies any earlier upgrades and can still edit the old fields.
3. Decide each row with someone who knows the records:

| Rule | Usual repair |
| --- | --- |
| `statuses disagree` | Open `#/job/<id>` and choose **Edit job details**. Select the wanted status, add a space to the end of the title and save. The space is what enables Save when the wanted status is already shown, and it is not stored. Beneath an archived customer, an archived job can only stay archived until the customer is restored. |
| `both lead and completed` | Open `#/editor/<id>`, untick one and save. |
| `unused lane or level has a value` | Copy the value into the customer's notes if it matters, stop the application, then store empty strings in both columns with a SQLite editor. |
| `status flag is not true or false` | Stop the application, then store 0 or 1 with a SQLite editor. |

One customer without an author stops that release's customer list loading, so use the addresses above. It also cannot open that customer or that customer's job pages. Repair such a job on the Job Board by choosing a different status other than Archived, then the wanted one.

Use a SQLite editor on the stopped copy for soft-deleted rows, customers without an author, and their jobs that have no status selector on the board. For a job, store the chosen lane and only its matching flag, with all three flags 0 for Planned.

4. Stop the application and repeat the audit until `conflicts` is empty, then start the new version on the copy.

## Relationships

SQLite enforces the links between customers, jobs, messages, appointments, files, staff and job history. A row cannot name a missing parent or another customer's job, and a parent with dependants cannot be deleted. File bytes are the only cascade: they go with their file. Archive and soft delete keep their rows, so nothing cascades and restore still works.

## Repair broken relationships

If broken rows exist, the upgrade stops before changing the database and prints their tables and IDs. Nothing is deleted or reassigned for you.

1. Keep the stopped original untouched and work on a copy of the whole data directory.
2. Run `node tools/audit-workflows.cjs` on the copy's database for the full list.
3. Decide each row with someone who knows the records, then correct the copy with a SQLite editor:

| Rule | Usual repair |
| --- | --- |
| A customer reference | Restore the customer from a backup, or choose the correct customer deliberately. |
| `jobSlug+customerSlug references job` | Correct the pair. An empty `jobSlug` makes the row customer-wide. |
| An author, assignee or recipient | Choose the correct account, or store an empty string for none. |
| A follow, read marker or saved view | Remove the row; it holds only that person's preference. |
| A history event | Restore the missing parent. For a missing message only, an empty `messageId` is valid. |
| File bytes without a file | Restore the file's row, or export the bytes before removing them. |
| `customer matches work kind` | Choose a customer. Make work internal only if it truly is. |
| `has a customer, job or team board` | Choose the customer or internal project the row belongs to. |

4. Repeat the audit until `brokenRelationships` is empty, then start the new version on the copy.

## Verification commands

```sh
node tools/build.cjs
node --test test/*.test.cjs
node tools/prepare-public.cjs ../publish/new-reviewed-source
node tools/check-public.cjs ../publish/new-reviewed-source
```

Use a new export destination. The exporter refuses to overwrite existing exports and regenerates the source manifest. Deployment and Git publication are separate steps.
