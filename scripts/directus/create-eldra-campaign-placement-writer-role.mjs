#!/usr/bin/env node
// Provisions the least-privilege `eldra_campaign_placement_writer` Postgres
// role -- Campaigns & Parties placement/history atomicity.
//
// server/utils/character-campaign-placement-atomic.ts is the ONLY runtime
// caller of this role's connection string
// (`ELDRA_CAMPAIGN_PLACEMENT_DB_URL`). Mirrors
// scripts/directus/create-eldra-recovery-writer-role.mjs's own structure
// exactly, including its safety guards -- this is real DDL (CREATE ROLE,
// GRANT), issued directly against Postgres, not through Directus's REST API.
//
// EXACT GRANT SET, AND WHY:
//
//   GRANT CONNECT ON DATABASE <db> TO eldra_campaign_placement_writer;
//   GRANT USAGE ON SCHEMA public TO eldra_campaign_placement_writer;
//   GRANT SELECT, INSERT, UPDATE ON character_campaign_placements
//     TO eldra_campaign_placement_writer;
//   GRANT SELECT, INSERT ON character_party_placement_history
//     TO eldra_campaign_placement_writer;
//
// character_campaign_placements: this role owns every write to this table
// (insert a new active span, conditionally move/clear party_id, end a
// span) -- a plain table-level grant is appropriate, same posture
// eldra_invitations_writer has on world_invitations, since this feature
// fully owns this table (no column needs to stay hidden from it, unlike
// eldra_recovery_writer's narrower column-scoped grant on the
// NOT-fully-owned eldra_accounts).
//
// character_party_placement_history: INSERT (append-only audit log, never
// updated/deleted once written) plus, as of the 2026-12-17 cache-coherency
// fix, SELECT too -- character-campaign-placement-atomic.ts's own
// readPartyHistoryForEntityAtomic/readPartyHistoryForCampaignAtomic read
// this table directly via this same role/pool, replacing the Directus REST
// reads that were vulnerable to Directus's own response cache never being
// invalidated by this module's raw-SQL writes (see that module's "READS
// LIVE HERE TOO" header comment for the full root-cause writeup). Still no
// UPDATE/DELETE -- nothing ever mutates a written history row.
//
// NO PRIVILEGE ON ANY OTHER TABLE. campaigns, parties,
// campaign_memberships, entities, and every Directus-internal table stay
// completely inaccessible to this role.
//
// SAFETY GUARDS, identical posture to create-eldra-recovery-writer-role.mjs:
// - Refuses to run without an explicit `--confirm` flag.
// - Reads the connection string from `ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL`
//   (falling back to `DIRECTUS_ADMIN_DB_URL` if set) -- a role capable of
//   CREATE ROLE/GRANT, NEVER the `eldra_campaign_placement_writer`
//   connection string itself.
// - Dry-run by default: without `--confirm`, prints the exact statements
//   it would run and exits without connecting to any database at all.
// - Idempotent: checks `pg_roles` before CREATE ROLE; every GRANT is
//   naturally idempotent.
// - NO CREDENTIAL VALUES PRINTED, EVER. The operator supplies a password
//   via ELDRA_CAMPAIGN_PLACEMENT_WRITER_PASSWORD, generated through their
//   own secret-management process.
//
// Any environment running Campaigns & Parties -- including local dev --
// needs this role provisioned and ELDRA_CAMPAIGN_PLACEMENT_DB_URL set
// before placement writes (assign/move/unassign/archive cascades) will
// succeed; see character-campaign-placement-atomic.ts's own header.

import pg from 'pg'

const ROLE_NAME = 'eldra_campaign_placement_writer'
const DEFAULT_PASSWORD_ENV = 'ELDRA_CAMPAIGN_PLACEMENT_WRITER_PASSWORD'

const ADMIN_DATABASE_URL =
  process.env.ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL
  || process.env.DIRECTUS_ADMIN_DB_URL

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')

const DRY_RUN_STATEMENTS = [
  `CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '<taken from ${DEFAULT_PASSWORD_ENV}, only if the role does not already exist>';`,
  `GRANT CONNECT ON DATABASE <database> TO ${ROLE_NAME};`,
  `GRANT USAGE ON SCHEMA public TO ${ROLE_NAME};`,
  `GRANT SELECT, INSERT, UPDATE ON character_campaign_placements TO ${ROLE_NAME};`,
  `GRANT SELECT, INSERT ON character_party_placement_history TO ${ROLE_NAME};`
]

console.log(`Provisioning: least-privilege role '${ROLE_NAME}' for character-campaign-placement-atomic.ts`)
console.log('')

if (!confirmed) {
  console.log('Statements this script would run:')
  for (const statement of DRY_RUN_STATEMENTS) console.log(`  ${statement}`)
  console.log('')
  console.log('DRY RUN (default) -- no database connection was made, nothing was executed.')
  console.log('Re-run with --confirm to actually apply this against the database named by')
  console.log('ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL (or DIRECTUS_ADMIN_DB_URL).')
  process.exit(0)
}

if (!ADMIN_DATABASE_URL) {
  console.error('No admin database URL is set (ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL / DIRECTUS_ADMIN_DB_URL) -- refusing to run --confirm without one.')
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
  await client.query(`GRANT SELECT, INSERT, UPDATE ON character_campaign_placements TO ${ROLE_NAME}`)
  await client.query(`GRANT SELECT, INSERT ON character_party_placement_history TO ${ROLE_NAME}`)

  console.log('Grants applied (idempotent -- safe to re-run).')
  console.log('')
  console.log(`Set ELDRA_CAMPAIGN_PLACEMENT_DB_URL to: postgres://${ROLE_NAME}:<password>@<host>:<port>/${databaseName}`)
} catch (error) {
  console.error('Provisioning failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}

function quoteIdent(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`
}
