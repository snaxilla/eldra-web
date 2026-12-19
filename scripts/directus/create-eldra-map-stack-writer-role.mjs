#!/usr/bin/env node
// Provisions the least-privilege `eldra_map_stack_writer` Postgres role --
// Map Layer Stack atomic persistence.
//
// WHY A ROLE AT ALL: stack edits (reorder, reparent, create/delete layer)
// must be genuinely atomic compare-and-set against a revision. Directus's
// filtered PATCH is not (see server/utils/content-workspace-entity-atomic.ts's
// header: ids are resolved by a separate earlier SELECT, then written
// `WHERE id IN (keys)`), so a SELECT ... FOR UPDATE transaction issued
// directly against the same Postgres is the only available guarantee --
// exactly the pattern the other *_DB_URL roles already use.
// server/utils/map-layer-stack-atomic.ts is the ONLY runtime caller of this
// role's connection string (`ELDRA_MAP_STACK_DB_URL`).
//
// EXACT GRANT SET:
//
//   GRANT CONNECT ON DATABASE <db> TO eldra_map_stack_writer;
//   GRANT USAGE ON SCHEMA public TO eldra_map_stack_writer;
//   GRANT SELECT, INSERT, UPDATE ON map_layer_stacks TO eldra_map_stack_writer;
//   GRANT SELECT, INSERT, UPDATE, DELETE ON map_stack_layers TO eldra_map_stack_writer;
//
// The legacy `map_layers` table (unrelated to the stack) is never granted; if a
// previous run of this script granted it, this script REVOKEs that again.
//
// map_stack_layers needs DELETE (deleting a layer removes its row); map_layer_stacks
// never loses a row. NO privilege on maps, map_pins, scene_layer_objects or
// any other table: the role cannot read or alter a Pin, Label, Road or
// Overlay -- it only ever touches the stack tables.
//
// SAFETY GUARDS (identical posture to the other writer-role scripts):
// - Refuses to run without an explicit `--confirm` flag; dry-run by default.
// - Reads the admin connection string from `ELDRA_MAP_STACK_ADMIN_DB_URL`
//   (falling back to `DIRECTUS_ADMIN_DB_URL`) -- never the writer URL.
// - Idempotent: checks `pg_roles` before CREATE ROLE; GRANTs are idempotent.
// - NO CREDENTIAL VALUES PRINTED. The operator supplies the password via
//   ELDRA_MAP_STACK_WRITER_PASSWORD.
//
// Order: run create-map-layer-stack-schema.mjs (bootstrap) FIRST so the
// tables exist, then this script, then set ELDRA_MAP_STACK_DB_URL.

import pg from 'pg'

const ROLE_NAME = 'eldra_map_stack_writer'
const DEFAULT_PASSWORD_ENV = 'ELDRA_MAP_STACK_WRITER_PASSWORD'

const ADMIN_DATABASE_URL =
  process.env.ELDRA_MAP_STACK_ADMIN_DB_URL
  || process.env.DIRECTUS_ADMIN_DB_URL

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')

const DRY_RUN_STATEMENTS = [
  `CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '<taken from ${DEFAULT_PASSWORD_ENV}, only if the role does not already exist>';`,
  `GRANT CONNECT ON DATABASE <database> TO ${ROLE_NAME};`,
  `GRANT USAGE ON SCHEMA public TO ${ROLE_NAME};`,
  `GRANT SELECT, INSERT, UPDATE ON map_layer_stacks TO ${ROLE_NAME};`,
  `GRANT SELECT, INSERT, UPDATE, DELETE ON map_stack_layers TO ${ROLE_NAME};`,
  `REVOKE ALL ON map_layers FROM ${ROLE_NAME};  -- only if the legacy table exists; defensive`
]

console.log(`Provisioning: least-privilege role '${ROLE_NAME}' for map-layer-stack-atomic.ts`)
console.log('')

if (!confirmed) {
  console.log('Statements this script would run:')
  for (const statement of DRY_RUN_STATEMENTS) console.log(`  ${statement}`)
  console.log('')
  console.log('DRY RUN (default) -- no database connection was made, nothing was executed.')
  console.log('Re-run with --confirm to actually apply this against the database named by')
  console.log('ELDRA_MAP_STACK_ADMIN_DB_URL (or DIRECTUS_ADMIN_DB_URL).')
  process.exit(0)
}

if (!ADMIN_DATABASE_URL) {
  console.error('No admin database URL is set (ELDRA_MAP_STACK_ADMIN_DB_URL / DIRECTUS_ADMIN_DB_URL) -- refusing to run --confirm without one.')
  process.exit(1)
}

const client = new pg.Client({ connectionString: ADMIN_DATABASE_URL })

try {
  await client.connect()
  const databaseName = client.database
  if (!databaseName) throw new Error('Could not determine the target database name from the connection string.')

  const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ROLE_NAME])
  const roleExists = existing.rowCount > 0

  if (!roleExists) {
    const password = process.env[DEFAULT_PASSWORD_ENV]
    if (!password) {
      console.error(`Refusing to create '${ROLE_NAME}': ${DEFAULT_PASSWORD_ENV} is not set.`)
      console.error(`Generate a password with your own secret-management process (e.g. \`openssl rand -hex 32\`),`)
      console.error(`set ${DEFAULT_PASSWORD_ENV} to it, and re-run with --confirm. This script never invents`)
      console.error('or prints a credential value.')
      await client.end()
      process.exit(1)
    }
    // CREATE ROLE's PASSWORD clause does not accept a bound parameter --
    // same note create-eldra-recovery-writer-role.mjs documents. The
    // password is operator-supplied via the env var above, never request/
    // user input, so a literal with manual quote-escaping is safe. Never
    // logged.
    await client.query(`CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '${password.replace(/'/g, "''")}'`)
    console.log(`Created role '${ROLE_NAME}' (password taken from ${DEFAULT_PASSWORD_ENV}, not printed).`)
  } else {
    console.log(`Role '${ROLE_NAME}' already exists -- CREATE ROLE skipped, password untouched.`)
  }

  await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(databaseName)} TO ${ROLE_NAME}`)
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT, INSERT, UPDATE ON map_layer_stacks TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON map_stack_layers TO ${ROLE_NAME}`)

  // Defensive: the legacy map_layers table is not the stack's and must stay
  // unreachable from this role (a pre-rename run may have granted it).
  const legacy = await client.query("SELECT to_regclass('public.map_layers') AS t")
  if (legacy.rows[0].t) await client.query(`REVOKE ALL ON map_layers FROM ${ROLE_NAME}`)

  console.log('Grants applied (idempotent -- safe to re-run).')
  console.log('')
  console.log(`Set ELDRA_MAP_STACK_DB_URL to: postgres://${ROLE_NAME}:<password>@<host>:<port>/${databaseName}`)
} catch (error) {
  console.error('Provisioning failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}

function quoteIdent(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`
}
