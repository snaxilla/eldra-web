#!/usr/bin/env node
// GALLERY -- safe folder Delete, Part B.
//
// UNLIKE every sibling schema script in this directory, this one does NOT
// go through Directus's Collections/Fields REST API -- a real, DB-
// enforced restrictive foreign key is not something that API manages
// (same reasoning create-resources-unique-index.mjs's own header gives
// for why ITS unique index needed raw DDL: Directus manages columns and
// relations metadata, not arbitrary constraints). This is real DDL,
// issued directly against the Postgres instance Directus itself uses,
// via the same `pg` client create-resources-unique-index.mjs uses.
//
// WHAT THIS DOES, AND WHY
// -----------------------------------------------------------------------
// Adds two RESTRICTIVE foreign keys:
//   media_folders.parent_folder_id  -> media_folders.id   ON DELETE RESTRICT
//   directus_files.folder_ref       -> media_folders.id   ON DELETE RESTRICT
//
// media-folders.ts's own header comment (see deleteFolder below) already
// identified this as the fix needed to make folder deletion safe:
// Directus access here is plain sequential REST requests with no
// transaction, so an application-level "check zero files/children, then
// DELETE" can never be atomic -- a file move or child-folder create
// landing in the gap between the check and the delete would silently
// orphan a reference. A real FK constraint closes that race at the
// database engine itself: Postgres will refuse ANY delete of a
// media_folders row that is still referenced, at the instant of the
// delete, regardless of what any application-level check believed a
// moment earlier. This is what makes "a concurrent file assignment or
// child creation cannot leave an orphan regardless of which operation
// wins" true as an invariant, not a best-effort.
//
// NULLs are unaffected: a FK constraint only restricts non-null values to
// matching an existing row; every existing root-level folder
// (parent_folder_id: null) and every existing unfiled file (folder_ref:
// null) is untouched by this migration.
//
// NOT VALID / VALIDATE CONSTRAINT two-step (not a single ADD CONSTRAINT):
// adding a FK as NOT VALID takes only a brief metadata lock and does not
// scan existing rows, so it is safe to run against a live, in-use table.
// VALIDATE CONSTRAINT then scans existing data to confirm it actually
// satisfies the constraint -- it takes a lock weak enough to allow
// concurrent reads/writes, but it is still a real scan, so it is run as
// its own separate statement/step rather than hidden inside the same
// transaction as the ADD.
//
// PREREQUISITE -- READ FIRST
// -----------------------------------------------------------------------
// Run scripts/directus/check-media-folders-orphans.mjs FIRST (read-only)
// against the SAME instance. If it reports any orphan, this migration
// will fail outright at the VALIDATE step (Postgres refuses to validate a
// constraint over data that violates it) -- safely, since NOT VALID means
// the ADD itself always succeeds even if validation later fails, but do
// not run this against production expecting it to just work if orphans
// are known to exist; repair them by hand first (out of scope here).
//
// SAFETY GUARDS (same convention as create-resources-unique-index.mjs)
// -----------------------------------------------------------------------
// - Refuses to run without an explicit `--confirm` flag; dry-run by
//   default, prints the exact statements and exits.
// - Reads the connection string from DIRECTUS_ADMIN_DB_URL (the existing,
//   established convention for "admin access to the same Postgres
//   instance Directus itself uses" -- see
//   create-workspace-entity-writer-role.mjs/verify-workspace-writer.mjs's
//   own fallback chain), never Directus's own token.
// - Idempotent: checks information_schema.table_constraints first; a
//   constraint that already exists is skipped, not re-added or errored
//   on.
//
// THIS SCRIPT HAS BEEN RUN WITH --confirm AND VERIFIED against a real,
// self-provisioned disposable Directus 11.12.0 + Postgres 16 pair (own
// containers, own credentials, torn down afterward) -- both constraints
// landed (`convalidated = t` in `pg_constraint`), and
// tests/integration/media-folders-delete-atomic.integration.test.ts
// exercises the resulting guarantee through the real `deleteFolder`
// route, not a simulated error shape. It has NEVER been run with
// --confirm against production or any other real environment.

import pg from 'pg'

const DATABASE_URL =
  process.env.DIRECTUS_ADMIN_DB_URL ||
  process.env.ELDRA_WORKSPACE_ADMIN_DB_URL ||
  process.env.DIRECTUS_DB_URL

const CONSTRAINTS = [
  {
    name: 'fk_media_folders_parent_folder_id',
    table: 'media_folders',
    column: 'parent_folder_id',
    refTable: 'media_folders',
    refColumn: 'id'
  },
  {
    name: 'fk_directus_files_folder_ref',
    table: 'directus_files',
    column: 'folder_ref',
    refTable: 'media_folders',
    refColumn: 'id'
  }
]

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')

function statementsFor(c) {
  return [
    `ALTER TABLE ${c.table} ADD CONSTRAINT ${c.name} FOREIGN KEY (${c.column}) REFERENCES ${c.refTable} (${c.refColumn}) ON DELETE RESTRICT NOT VALID;`,
    `ALTER TABLE ${c.table} VALIDATE CONSTRAINT ${c.name};`
  ]
}

console.log('Migration: restrictive foreign keys for media_folders / directus_files.folder_ref')
console.log('')
for (const c of CONSTRAINTS) {
  console.log(`-- ${c.table}.${c.column} -> ${c.refTable}.${c.refColumn}`)
  for (const stmt of statementsFor(c)) console.log(stmt)
  console.log('')
}

if (!confirmed) {
  console.log('DRY RUN (default) -- no database connection was made, nothing was executed.')
  console.log('Run scripts/directus/check-media-folders-orphans.mjs first against the same instance.')
  console.log('Re-run this script with --confirm to actually apply, using DIRECTUS_ADMIN_DB_URL.')
  process.exit(0)
}

if (!DATABASE_URL) {
  console.error('No admin database URL is set (DIRECTUS_ADMIN_DB_URL / ELDRA_WORKSPACE_ADMIN_DB_URL / DIRECTUS_DB_URL) -- refusing to run --confirm without one.')
  process.exit(1)
}

const client = new pg.Client({ connectionString: DATABASE_URL })

async function constraintExists(name) {
  const res = await client.query(
    'SELECT 1 FROM information_schema.table_constraints WHERE constraint_name = $1',
    [name]
  )
  return res.rowCount > 0
}

try {
  await client.connect()

  for (const c of CONSTRAINTS) {
    if (await constraintExists(c.name)) {
      console.log(`Constraint already exists, skipping: ${c.name}`)
      continue
    }

    console.log(`Applying ${c.name} ...`)
    for (const stmt of statementsFor(c)) {
      await client.query(stmt)
    }
    console.log(`Done: ${c.name}`)
  }

  console.log('Migration complete.')
} catch (error) {
  console.error('Migration failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}
