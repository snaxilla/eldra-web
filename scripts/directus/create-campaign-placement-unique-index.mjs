#!/usr/bin/env node
// Migration: partial unique index on character_campaign_placements --
// Campaigns & Parties foundation.
//
// UNLIKE every ordinary `create-*-schema.mjs` script in this directory,
// this one does NOT go through Directus's Collections/Fields REST API --
// a unique INDEX is not something that API exposes (it manages
// columns/relations, never constraints/indexes directly). This is real
// DDL, issued directly against the Postgres instance Directus itself uses.
// Same precedent as create-resources-unique-index.mjs; read that script's
// own header first if this one is unfamiliar.
//
// WHAT THIS DOES, AND WHY IT IS SAFE
// -----------------------------------------------------------------------
// CREATE UNIQUE INDEX ... ON character_campaign_placements(entity_id)
//   WHERE status = 'active'
//
// A character may have at most one ACTIVE Campaign placement at a time
// (and, since party_id lives on the SAME row as campaign_id, at most one
// active Party within it too -- see create-campaigns-schema.mjs's own
// header). Without a database-level constraint, two concurrent "assign
// this character" requests could both pass an application-level
// check-then-insert and leave two active rows for the same entity_id --
// the exact non-atomic read-modify-write hazard
// character-resource-atomic.ts's own header documents for a different
// table. This index makes Postgres itself reject the second INSERT with a
// unique-violation error the moment it would create a second active row,
// regardless of request timing -- server/utils/character-campaign-placements.ts's
// own placement-write function catches that specific error and reports a
// clean 409, rather than relying on an apparently-safe check-then-write
// in application code alone.
//
// NO NEW RUNTIME DATABASE ROLE OR GRANT IS NEEDED. Unlike
// character-resource-atomic.ts (which performs its own writes over a raw
// `pg` connection because Directus's two-phase select-then-update is
// provably non-atomic for arithmetic-on-a-JSON-blob), this feature's
// writes go through ordinary `directusServiceRequest` POST/PATCH calls --
// this index alone is what makes a plain `INSERT` safe under concurrency
// here; no atomic-write module, and no new runtime credential, exists or
// is needed for this collection. This script's own DDL connection
// (ELDRA_CAMPAIGN_SCHEMA_DB_URL, below) is used ONCE, by hand, at migration
// time, and is never read by any server route or utility at runtime.
//
// This is additive and non-destructive: nothing is deleted or rewritten,
// and there are zero existing rows before this collection's own schema
// script (create-campaigns-schema.mjs) has even run, so nothing can
// violate it. CREATE UNIQUE INDEX CONCURRENTLY is used so this can run
// against a live, in-use table without a blocking lock.
//
// SAFETY GUARDS
// -----------------------------------------------------------------------
// - Refuses to run without an explicit `--confirm` flag.
// - Reads the connection string from `ELDRA_CAMPAIGN_SCHEMA_DB_URL` -- a
//   privileged (schema-owner/admin) Postgres connection string used ONLY
//   for this one-off DDL statement, deliberately NOT the same name as
//   `ELDRA_RESOURCE_DB_URL` (that one names a distinct, already-documented
//   RUNTIME credential for a different, unrelated module -- reusing its
//   name here would blur two separate credentials with separate
//   lifetimes).
// - Dry-run by default: without `--confirm`, prints the exact statement it
//   would run and exits without connecting to any database at all.
// - Idempotent: `IF NOT EXISTS` means re-running this script against an
//   instance where the index already exists is a safe no-op, not an error.
//
// THIS SCRIPT HAS NOT BEEN RUN WITH --confirm AGAINST ANY ENVIRONMENT BY
// ITS OWN AUTHOR. Per CLAUDE.md's Deployment Checklist, running schema
// migrations against a real instance is an explicit, separately-approved
// step -- this script only makes that step possible, cleanly and safely,
// when an operator chooses to take it.

import pg from 'pg'

const DATABASE_URL = process.env.ELDRA_CAMPAIGN_SCHEMA_DB_URL

const INDEX_NAME = 'uq_character_campaign_placements_active_entity'

const STATEMENT = `
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX_NAME}
  ON character_campaign_placements (entity_id)
  WHERE status = 'active';
`.trim()

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')

console.log('Migration: partial unique index for character_campaign_placements')
console.log('')
console.log('Statement to run:')
console.log(STATEMENT)
console.log('')

if (!confirmed) {
  console.log('DRY RUN (default) -- no database connection was made, nothing was executed.')
  console.log('Re-run with --confirm to actually apply this migration against the database')
  console.log('named by ELDRA_CAMPAIGN_SCHEMA_DB_URL. This script must run AFTER')
  console.log('create-campaigns-schema.mjs has created the character_campaign_placements')
  console.log('collection, and BEFORE any code that writes to it is deployed.')
  process.exit(0)
}

if (!DATABASE_URL) {
  console.error('ELDRA_CAMPAIGN_SCHEMA_DB_URL is not set -- refusing to run --confirm without it.')
  process.exit(1)
}

// CREATE INDEX CONCURRENTLY cannot run inside a transaction block -- a
// single statement, autocommit, on its own dedicated connection.
const client = new pg.Client({ connectionString: DATABASE_URL })

try {
  await client.connect()
  console.log(`Connected. Applying ${INDEX_NAME} ...`)
  await client.query(STATEMENT)
  console.log('Done. Index created (or already existed).')
} catch (error) {
  console.error('Migration failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}
