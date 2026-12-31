#!/usr/bin/env node
// Least-privilege grants so server/utils/character-holdings-atomic.ts can
// record V2 grants/trades in the SAME transaction that moves the holdings.
//
// It runs as the `eldra_resource_writer` role (ELDRA_RESOURCE_DB_URL) -- the
// role that already has SELECT/INSERT/UPDATE on block_instances and SELECT on
// entities. This adds, and only adds:
//
//   GRANT SELECT, INSERT, UPDATE ON character_sheet_inventory_transfers TO <role>;
//   GRANT USAGE, SELECT ON SEQUENCE character_sheet_inventory_transfers_id_seq TO <role>;
//
// No DELETE (the ledger is never deleted by this path), no privilege on any
// other table. Same posture and guards as the other create-*-writer-role
// scripts: dry-run by default, `--confirm` to apply, an ADMIN connection
// string (never the writer's), idempotent, never prints credentials. The role
// itself must already exist (it is created with the resource tables); this
// script does not create or alter it.
//
//   ELDRA_RESOURCE_ADMIN_DB_URL (or DIRECTUS_ADMIN_DB_URL)  admin connection
//   ELDRA_RESOURCE_WRITER_ROLE                              override role name (tests)
//
// Run extend-inventory-transfer-ledger-v2.mjs first (columns), then this.

import pg from 'pg'

const ROLE_NAME = process.env.ELDRA_RESOURCE_WRITER_ROLE || 'eldra_resource_writer'
const TABLE = 'character_sheet_inventory_transfers'
const SEQUENCE = `${TABLE}_id_seq`
const ADMIN_DATABASE_URL = process.env.ELDRA_RESOURCE_ADMIN_DB_URL || process.env.DIRECTUS_ADMIN_DB_URL
const confirmed = process.argv.slice(2).includes('--confirm')

if (!/^[a-z_][a-z0-9_]*$/.test(ROLE_NAME)) {
  console.error('Invalid role name.')
  process.exit(1)
}

const STATEMENTS = [
  `GRANT SELECT, INSERT, UPDATE ON ${TABLE} TO ${ROLE_NAME}`,
  `GRANT USAGE, SELECT ON SEQUENCE ${SEQUENCE} TO ${ROLE_NAME}`
]

console.log(`Provisioning: ledger access for role '${ROLE_NAME}' (V2 holdings transactions)`)
if (!confirmed) {
  console.log('Statements this script would run:')
  for (const statement of STATEMENTS) console.log(`  ${statement};`)
  console.log('DRY RUN (default) -- nothing was executed. Re-run with --confirm.')
  process.exit(0)
}
if (!ADMIN_DATABASE_URL) {
  console.error('No admin database URL is set (ELDRA_RESOURCE_ADMIN_DB_URL / DIRECTUS_ADMIN_DB_URL) -- refusing to run --confirm without one.')
  process.exit(1)
}

const client = new pg.Client({ connectionString: ADMIN_DATABASE_URL })
try {
  await client.connect()
  const role = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ROLE_NAME])
  if (!role.rowCount) throw new Error(`Role '${ROLE_NAME}' does not exist; provision the resource writer role first.`)
  for (const statement of STATEMENTS) await client.query(statement)
  console.log('Grants applied (idempotent -- safe to re-run).')
} catch (error) {
  console.error('Provisioning failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}
