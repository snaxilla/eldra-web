// Encounter revision log -- two new, additive collections. No existing
// collection is altered. Idempotent; fails rather than adopting a same-named
// collection with a different shape.
//
//   node scripts/directus/create-encounter-revisions-schema.mjs
//
// Env: DIRECTUS_URL, DIRECTUS_TOKEN (or DIRECTUS_SCHEMA_TOKEN).
//
// encounter_revisions -- append-only. One row per committed encounter write.
//   The CURRENT state is the row with the highest `revision` for an
//   encounter. Two database-enforced uniqueness rules do all the work, with no
//   new database role or connection string:
//     revision_key  "<encounterId>:<revision>"      -- only ONE writer can
//                   create revision N+1; the loser gets a unique violation.
//     request_key   "<encounterId>:<requestId>"     -- a retried request can
//                   never commit twice, including after an app restart.
//   Rows are NOT pruned in this first pass (growth is documented in
//   .github/docs/architecture/encounter-tracker.md).
//
// encounter_active_slots -- at most one row per World (slot_key unique): the
//   World's single running/paused encounter. See encounter-active-slot.ts.
import { pathToFileURL } from 'node:url'
import { createDirectusClient, findSchemaProblems, listCollections, listFields, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

export const ENCOUNTER_REVISIONS_COLLECTION = {
  collection: 'encounter_revisions',
  icon: 'history',
  note: 'Append-only encounter state revisions. Current state = highest revision per encounter.',
  fields: [
    { field: 'world_id', type: 'integer', required: true, indexed: true },
    { field: 'encounter_id', type: 'integer', required: true, indexed: true },
    { field: 'revision', type: 'integer', required: true },
    { field: 'revision_key', type: 'string', required: true, unique: true, maxLength: 128, note: '<encounterId>:<revision>. Unique: one writer per revision.' },
    { field: 'request_key', type: 'string', unique: true, maxLength: 200, note: '<encounterId>:<requestId>. Unique when set: a request commits once.' },
    { field: 'request_fingerprint', type: 'string', maxLength: 64, note: 'Hash of the original operation, so an id reused for a different action is detected.' },
    { field: 'action_type', type: 'string', required: true, maxLength: 40 },
    { field: 'actor_account_id', type: 'string', required: true },
    { field: 'state', type: 'json', required: true },
    { field: 'created_at', type: 'timestamp', required: true }
  ]
}

export const ENCOUNTER_ACTIVE_SLOTS_COLLECTION = {
  collection: 'encounter_active_slots',
  icon: 'lock',
  note: 'At most one running/paused encounter per World (slot_key unique).',
  fields: [
    { field: 'slot_key', type: 'string', required: true, unique: true, maxLength: 64, note: 'world:<worldId>' },
    { field: 'world_id', type: 'integer', required: true, indexed: true },
    { field: 'encounter_id', type: 'integer', required: true },
    { field: 'acquired_at', type: 'timestamp', required: true }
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

export async function provisionEncounterRevisionsSchema(dx, log = console.log) {
  await provisionOne(dx, ENCOUNTER_REVISIONS_COLLECTION, log)
  await provisionOne(dx, ENCOUNTER_ACTIVE_SLOTS_COLLECTION, log)
}

async function main() {
  const config = resolveDirectusConfig()
  if (!config.token) throw new Error('Missing Directus token for schema migration.')
  await provisionEncounterRevisionsSchema(createDirectusClient(config))
  console.log('Encounter revision schema is ready.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
