#!/usr/bin/env node
// Provisions the least-privilege `eldra_recovery_writer` Postgres role --
// Password Recovery for Invited Players.
//
// server/utils/password-reset-atomic.ts and server/utils/local-sessions.ts
// are the ONLY runtime callers of this role's connection string
// (`ELDRA_RECOVERY_DB_URL`). Mirrors
// scripts/directus/create-invitations-writer-role.mjs's own structure
// exactly, including its safety guards -- this is real DDL (CREATE ROLE,
// GRANT), issued directly against Postgres, not through Directus's REST
// API.
//
// EXACT GRANT SET, AND WHY:
//
//   GRANT CONNECT ON DATABASE <db> TO eldra_recovery_writer;
//   GRANT USAGE ON SCHEMA public TO eldra_recovery_writer;
//   GRANT SELECT, UPDATE ON eldra_password_reset_tokens TO eldra_recovery_writer;
//   GRANT SELECT (id, active_reset_token_hash, reset_fence_acquired_at,
//                 reset_blocked_reason, reset_generation),
//         UPDATE (active_reset_token_hash, reset_fence_acquired_at,
//                 reset_blocked_reason, reset_generation, updated_at)
//     ON eldra_accounts TO eldra_recovery_writer;
//
// `updated_at` is UPDATE-only (never read by this role) -- every atomic
// transition in password-reset-atomic.ts sets it alongside its own
// columns in the same statement, matching this table's existing
// updated_at convention elsewhere in the codebase.
//   GRANT INSERT ON eldra_local_sessions TO eldra_recovery_writer;
//
// eldra_password_reset_tokens: this role owns every conditional transition
// on this table (acquire-fence-and-consume, sibling invalidation), so a
// plain table-level grant is appropriate, same as eldra_invitations_writer
// gets on world_invitations.
//
// eldra_accounts: NOT owned by this feature -- display_name, status, and
// every other column stay completely inaccessible to this role. Column-
// scoped GRANT (Postgres supports this natively) is deliberately tighter
// than the invitations precedent, which didn't need it because
// world_invitations is a table that feature fully owns.
//
// eldra_local_sessions: INSERT only, no SELECT/UPDATE/DELETE. The one
// operation that genuinely needs raw-SQL atomicity is session issuance
// (local-sessions.ts's issueLocalSessionAtomic -- a single transaction
// that locks the eldra_accounts row, checks generation/fence/block state,
// and inserts the new session row only if all three pass). Resolving,
// refreshing, and revoking eldra_local_sessions rows are all ordinary,
// non-conditional writes and go through the Directus service token
// instead, the same tier of trust eldra_sessions already uses -- so this
// role has no read access to session rows at all.
//
// NO PRIVILEGE ON ANY DIRECTUS-INTERNAL TABLE. directus_sessions and every
// other Directus-owned system table are never touched by this role or any
// code in this feature -- session revocation for a Directus-credentialed
// principal is enforced entirely at Eldra's own boundary (the generation
// check and eldra_local_sessions), never by reaching into Directus's own
// schema.
//
// SAFETY GUARDS, identical posture to create-invitations-writer-role.mjs:
// - Refuses to run without an explicit `--confirm` flag.
// - Reads the connection string from `ELDRA_RECOVERY_ADMIN_DB_URL`
//   (falling back to `DIRECTUS_ADMIN_DB_URL` if set) -- a role capable of
//   CREATE ROLE/GRANT, NEVER the `eldra_recovery_writer` connection string
//   itself.
// - Dry-run by default: without `--confirm`, prints the exact statements
//   it would run and exits without connecting to any database at all.
// - Idempotent: checks `pg_roles` before CREATE ROLE; every GRANT is
//   naturally idempotent.
// - NO CREDENTIAL VALUES PRINTED, EVER. The operator supplies a password
//   via ELDRA_RECOVERY_WRITER_PASSWORD, generated through their own
//   secret-management process.
//
// THIS SCRIPT HAS BEEN RUN AND VERIFIED ONLY AGAINST A DISPOSABLE,
// THROWAWAY POSTGRES CONTAINER, never production. Production rollout is a
// separate, manual step -- see this pass's own Final Report for the exact
// Dokploy env vars, and note `PASSWORD_RECOVERY_ENABLED` must also stay
// unset until the Directus-role rollout gate this pass found is cleared.

import pg from 'pg'

const ROLE_NAME = 'eldra_recovery_writer'
const DEFAULT_PASSWORD_ENV = 'ELDRA_RECOVERY_WRITER_PASSWORD'

const ADMIN_DATABASE_URL =
  process.env.ELDRA_RECOVERY_ADMIN_DB_URL
  || process.env.DIRECTUS_ADMIN_DB_URL

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')

const DRY_RUN_STATEMENTS = [
  `CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '<taken from ${DEFAULT_PASSWORD_ENV}, only if the role does not already exist>';`,
  `GRANT CONNECT ON DATABASE <database> TO ${ROLE_NAME};`,
  `GRANT USAGE ON SCHEMA public TO ${ROLE_NAME};`,
  `GRANT SELECT, UPDATE ON eldra_password_reset_tokens TO ${ROLE_NAME};`,
  `GRANT SELECT (id, active_reset_token_hash, reset_fence_acquired_at, reset_blocked_reason, reset_generation), UPDATE (active_reset_token_hash, reset_fence_acquired_at, reset_blocked_reason, reset_generation, updated_at) ON eldra_accounts TO ${ROLE_NAME};`,
  `GRANT INSERT ON eldra_local_sessions TO ${ROLE_NAME};`
]

console.log(`Provisioning: least-privilege role '${ROLE_NAME}' for password-reset-atomic.ts / local-sessions.ts`)
console.log('')

if (!confirmed) {
  console.log('Statements this script would run:')
  for (const statement of DRY_RUN_STATEMENTS) console.log(`  ${statement}`)
  console.log('')
  console.log('DRY RUN (default) -- no database connection was made, nothing was executed.')
  console.log('Re-run with --confirm to actually apply this against the database named by')
  console.log('ELDRA_RECOVERY_ADMIN_DB_URL (or DIRECTUS_ADMIN_DB_URL).')
  process.exit(0)
}

if (!ADMIN_DATABASE_URL) {
  console.error('No admin database URL is set (ELDRA_RECOVERY_ADMIN_DB_URL / DIRECTUS_ADMIN_DB_URL) -- refusing to run --confirm without one.')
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
    // same note create-invitations-writer-role.mjs documents. The password
    // is operator-supplied via the env var above, never request/user
    // input, so a literal with manual quote-escaping is safe. Never
    // logged.
    await client.query(`CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '${password.replace(/'/g, "''")}'`)
    console.log(`Created role '${ROLE_NAME}' (password taken from ${DEFAULT_PASSWORD_ENV}, not printed).`)
  } else {
    console.log(`Role '${ROLE_NAME}' already exists -- CREATE ROLE skipped, password untouched.`)
  }

  await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(databaseName)} TO ${ROLE_NAME}`)
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT, UPDATE ON eldra_password_reset_tokens TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT (id, active_reset_token_hash, reset_fence_acquired_at, reset_blocked_reason, reset_generation) ON eldra_accounts TO ${ROLE_NAME}`)
  await client.query(`GRANT UPDATE (active_reset_token_hash, reset_fence_acquired_at, reset_blocked_reason, reset_generation, updated_at) ON eldra_accounts TO ${ROLE_NAME}`)
  await client.query(`GRANT INSERT ON eldra_local_sessions TO ${ROLE_NAME}`)

  console.log('Grants applied (idempotent -- safe to re-run).')
  console.log('')
  console.log(`Set ELDRA_RECOVERY_DB_URL to: postgres://${ROLE_NAME}:<password>@<host>:<port>/${databaseName}`)
} catch (error) {
  console.error('Provisioning failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}

function quoteIdent(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`
}
