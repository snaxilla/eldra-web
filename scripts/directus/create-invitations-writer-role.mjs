#!/usr/bin/env node
// Provisions the least-privilege `eldra_invitations_writer` Postgres role --
// Player Onboarding Pass 2 (Email Invite Flow).
//
// server/utils/world-invitation-atomic.ts is the ONLY runtime caller of
// this role's connection string (`ELDRA_INVITATIONS_DB_URL`). It performs
// real Postgres transactions directly against the database Directus
// itself uses, mirroring server/utils/character-resource-atomic.ts's own
// established pattern -- including this script's own structure, which
// mirrors scripts/directus/create-workspace-entity-writer-role.mjs's.
//
// UNLIKE every create-*-schema.mjs script in this directory, this does NOT
// go through Directus's Collections/Fields REST API -- a database ROLE and
// its GRANTs are not something that API exposes at all. This is real DDL
// (CREATE ROLE, GRANT), issued directly against Postgres.
//
// EXACT GRANT SET, AND WHY:
//
//   GRANT CONNECT ON DATABASE <db> TO eldra_invitations_writer;
//   GRANT USAGE ON SCHEMA public TO eldra_invitations_writer;
//   GRANT SELECT, UPDATE ON world_invitations TO eldra_invitations_writer;
//   GRANT SELECT, INSERT ON world_memberships TO eldra_invitations_writer;
//
// No DELETE, no INSERT on world_invitations (every row there is created
// through Directus's own REST API by server/utils/world-invitations.ts's
// createInvitation/resendInvitation, using the service token -- this role
// exists ONLY for the atomic claim/lease/finalize/revoke UPDATEs).
//
// world_memberships (Player Onboarding Pass 3): SELECT + INSERT ONLY --
// deliberately NOT UPDATE/DELETE. server/utils/world-invitation-atomic.ts's
// grantMembershipAndFinalizeInvitationAtomic is the ONLY caller that
// touches world_memberships through this role, and only to check for then
// insert a BRAND-NEW row inside the same transaction as its own
// invitation-finalize UPDATE (closing the split-brain window where a
// membership write could land while the invitation stayed needs_review --
// see that function's own header). Without UPDATE/DELETE, this role can
// never modify or remove an EXISTING membership row -- the ordinary GM
// "Add Member" flow (server/utils/world-memberships.ts's addMember/
// membershipExists/updateMemberRole/removeMember) is untouched and keeps
// using the Directus service token for everything else on that table.
//
// No privilege on any other table (directus_users, every other Eldra/
// Directus collection) -- those are read/written exclusively through
// Directus's own REST API with the ordinary service token, never through
// this role.
//
// SAFETY GUARDS, identical posture to create-workspace-entity-writer-role.mjs:
// - Refuses to run without an explicit `--confirm` flag.
// - Reads the connection string from `ELDRA_INVITATIONS_ADMIN_DB_URL`
//   (falling back to `DIRECTUS_ADMIN_DB_URL` if set) -- a role capable of
//   CREATE ROLE/GRANT, NEVER the `eldra_invitations_writer` connection
//   string itself (which is deliberately never granted that privilege).
// - Dry-run by default: without `--confirm`, prints the exact statements
//   it would run and exits without connecting to any database at all.
// - Idempotent: checks `pg_roles` before CREATE ROLE; every GRANT is
//   naturally idempotent (re-granting an already-held privilege is a
//   no-op, never an error).
// - NO CREDENTIAL VALUES PRINTED, EVER. This script never invents or
//   prints a password -- the operator supplies one via
//   ELDRA_INVITATIONS_WRITER_PASSWORD, generated through their own
//   secret-management process (e.g. `openssl rand -hex 32`). An existing
//   role's password is never touched by a re-run either way.
//
// THIS SCRIPT HAS BEEN RUN AND VERIFIED ONLY AGAINST A DISPOSABLE,
// THROWAWAY POSTGRES 16 CONTAINER, never production -- including the
// widened world_memberships grant added in Player Onboarding Pass 3.
// Production rollout (if/when INVITATIONS_ENABLED is ever flipped on) is a
// separate, manual step -- see this pass's own Final Report for the exact
// Dokploy env vars.

import pg from 'pg'

const ROLE_NAME = 'eldra_invitations_writer'
const DEFAULT_PASSWORD_ENV = 'ELDRA_INVITATIONS_WRITER_PASSWORD'

const ADMIN_DATABASE_URL =
  process.env.ELDRA_INVITATIONS_ADMIN_DB_URL
  || process.env.DIRECTUS_ADMIN_DB_URL

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')

const DRY_RUN_STATEMENTS = [
  `CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '<taken from ${DEFAULT_PASSWORD_ENV}, only if the role does not already exist>';`,
  `GRANT CONNECT ON DATABASE <database> TO ${ROLE_NAME};`,
  `GRANT USAGE ON SCHEMA public TO ${ROLE_NAME};`,
  `GRANT SELECT, UPDATE ON world_invitations TO ${ROLE_NAME};`,
  `GRANT SELECT, INSERT ON world_memberships TO ${ROLE_NAME};`
]

console.log(`Provisioning: least-privilege role '${ROLE_NAME}' for world-invitation-atomic.ts`)
console.log('')

if (!confirmed) {
  console.log('Statements this script would run:')
  for (const statement of DRY_RUN_STATEMENTS) console.log(`  ${statement}`)
  console.log('')
  console.log('DRY RUN (default) -- no database connection was made, nothing was executed.')
  console.log('Re-run with --confirm to actually apply this against the database named by')
  console.log('ELDRA_INVITATIONS_ADMIN_DB_URL (or DIRECTUS_ADMIN_DB_URL).')
  process.exit(0)
}

if (!ADMIN_DATABASE_URL) {
  console.error('No admin database URL is set (ELDRA_INVITATIONS_ADMIN_DB_URL / DIRECTUS_ADMIN_DB_URL) -- refusing to run --confirm without one.')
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
    // confirmed directly against Postgres (same note
    // create-workspace-entity-writer-role.mjs documents). The password is
    // operator-supplied via the env var above, never request/user input,
    // so a literal with manual quote-escaping is safe. Never logged.
    await client.query(`CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '${password.replace(/'/g, "''")}'`)
    console.log(`Created role '${ROLE_NAME}' (password taken from ${DEFAULT_PASSWORD_ENV}, not printed).`)
  } else {
    console.log(`Role '${ROLE_NAME}' already exists -- CREATE ROLE skipped, password untouched.`)
  }

  await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(databaseName)} TO ${ROLE_NAME}`)
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT, UPDATE ON world_invitations TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT, INSERT ON world_memberships TO ${ROLE_NAME}`)

  console.log('Grants applied (idempotent -- safe to re-run).')
  console.log('')
  console.log(`Set ELDRA_INVITATIONS_DB_URL to: postgres://${ROLE_NAME}:<password>@<host>:<port>/${databaseName}`)
} catch (error) {
  console.error('Provisioning failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}

function quoteIdent(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`
}
