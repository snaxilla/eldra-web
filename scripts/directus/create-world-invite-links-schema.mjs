// World invite links (link / QR joining) -- two new, additive collections.
// No existing collection (including world_invitations) is altered, so the
// email-invitation flow and its tests are untouched.
//
//   node scripts/directus/create-world-invite-links-schema.mjs
//
// Env: DIRECTUS_URL, DIRECTUS_TOKEN (or DIRECTUS_SCHEMA_TOKEN). Idempotent.
//
// world_invite_links -- one row per shareable link.
//   AVAILABILITY is derived, never written by an acceptance: a link is open
//   while status = 'active', expires_at is in the future and accepted_count
//   < max_uses. One Account accepting increments accepted_count; it never
//   closes the link for anybody else. Only revoke writes status.
//   registrations_used bounds how many Accounts may be CREATED through the
//   link (max(2 x max_uses, 3)); it is separate from accepted_count.
//   Both counters are written only by Postgres transactions (atomic module).
//   token_hash is the sha256 of the raw token (never stored), like
//   world_invitations.token_hash. campaign_id/party_id are optional
//   destinations; world/campaign/party consistency is validated in code at
//   creation and again at acceptance (Directus has no cross-collection FK).
//
// world_invite_link_acceptances -- one row per DISTINCT Account that
//   accepted a link. acceptance_key = "<linkId>:<accountId>" is UNIQUE, so a
//   retry or race can never record (or count) the same Account twice. It is
//   also what lets an already-accepted Account resume onboarding without
//   re-granting anything a manager has since removed.
import { pathToFileURL } from 'node:url'
import { createDirectusClient, findSchemaProblems, listCollections, listFields, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

export const WORLD_INVITE_LINKS_COLLECTION = {
  collection: 'world_invite_links',
  icon: 'link',
  note: 'Shareable Player invite links. See server/utils/world-invite-links.ts and world-invite-link-atomic.ts.',
  displayTemplate: 'world {{world_id}} ({{status}})',
  fields: [
    { field: 'world_id', type: 'integer', required: true, indexed: true },
    { field: 'campaign_id', type: 'uuid', note: 'Optional destination Campaign (campaigns.id).' },
    { field: 'party_id', type: 'uuid', note: 'Optional destination Party (parties.id); requires campaign_id.' },
    { field: 'token_hash', type: 'string', required: true, unique: true, maxLength: 255, note: 'SHA-256 hex of the raw token. The raw token is shown once at creation and never stored.' },
    { field: 'status', type: 'string', required: true, maxLength: 20, note: 'active | revoked. Expiry and exhaustion are derived, never written.' },
    { field: 'max_uses', type: 'integer', required: true, note: 'Maximum DISTINCT Accounts that may accept. 1 = single-use.' },
    { field: 'accepted_count', type: 'integer', required: true, defaultValue: 0, note: 'Distinct Accounts that have accepted. Written only by the atomic accept transaction.' },
    { field: 'registrations_used', type: 'integer', required: true, defaultValue: 0, note: 'Accounts provisioned THROUGH this link (invite-gated registration). Bounded by max(2 x max_uses, 3); separate from accepted_count, so registering never consumes a join.' },
    { field: 'created_by_account_id', type: 'uuid', required: true },
    { field: 'created_at', type: 'timestamp', required: true },
    { field: 'updated_at', type: 'timestamp', required: true },
    { field: 'expires_at', type: 'timestamp', required: true },
    { field: 'revoked_at', type: 'timestamp' }
  ]
}

export const WORLD_INVITE_LINK_ACCEPTANCES_COLLECTION = {
  collection: 'world_invite_link_acceptances',
  icon: 'how_to_reg',
  note: 'One row per distinct Account that accepted an invite link. acceptance_key is unique.',
  fields: [
    { field: 'link_id', type: 'uuid', required: true, indexed: true },
    { field: 'world_id', type: 'integer', required: true },
    { field: 'account_id', type: 'uuid', required: true, indexed: true },
    { field: 'acceptance_key', type: 'string', required: true, unique: true, maxLength: 128, note: '<linkId>:<accountId>. Unique: an Account is recorded (and counted) once per link.' },
    { field: 'world_membership_created', type: 'boolean', required: true, defaultValue: false },
    { field: 'campaign_membership_created', type: 'boolean', required: true, defaultValue: false },
    { field: 'accepted_at', type: 'timestamp', required: true }
  ]
}

async function provisionOne(dx, spec, log) {
  if ((await listCollections(dx)).has(spec.collection)) {
    const live = await listFields(dx, spec.collection)
    const expected = new Set(['id', ...spec.fields.map(field => field.field)])
    const foreign = [...live.keys()].filter(field => !expected.has(field))
    if (foreign.length > 0) {
      throw new Error(`Collection ${spec.collection} already exists with unexpected fields (${foreign.join(', ')}). Nothing was changed.`)
    }
  }
  await provisionCollection(dx, spec, log)
  const problems = await findSchemaProblems(dx, spec)
  if (problems.length > 0) throw new Error(`${spec.collection} schema is incomplete:\n  ${problems.join('\n  ')}`)
}

export async function provisionWorldInviteLinksSchema(dx, log = console.log) {
  await provisionOne(dx, WORLD_INVITE_LINKS_COLLECTION, log)
  await provisionOne(dx, WORLD_INVITE_LINK_ACCEPTANCES_COLLECTION, log)
}

async function main() {
  const config = resolveDirectusConfig()
  if (!config.token) throw new Error('Missing Directus token for schema migration.')
  await provisionWorldInviteLinksSchema(createDirectusClient(config))
  console.log('World invite links schema is ready.')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error?.message || String(error))
    process.exit(1)
  })
}
