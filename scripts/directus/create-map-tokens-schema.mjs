// Map tokens schema -- one new, additive collection. No existing collection is
// altered. Idempotent; fails rather than adopting a same-named collection with
// a different shape.
//
//   node scripts/directus/create-map-tokens-schema.mjs
//
// Env: DIRECTUS_URL, DIRECTUS_TOKEN (or DIRECTUS_SCHEMA_TOKEN).
//
// Written and read only through the Directus API with the application's
// service token, so Directus purges its own response cache on every write.
import { pathToFileURL } from 'node:url'
import { createDirectusClient, findSchemaProblems, listCollections, listFields, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

// Per-placement enemy health (additive; every field nullable or defaulted, so
// existing rows and older application code are unaffected). Null max_hp means
// "never initialized" -- no value is invented. See map-tokens.md, "Enemy health".
export const MAP_TOKEN_HEALTH_FIELDS = [
  { field: 'max_hp', type: 'integer', note: 'This placement\'s own maximum HP. Null = not initialized; never derived from the source after placement.' },
  { field: 'current_hp', type: 'integer', note: 'This placement\'s own current HP. Null = not initialized.' },
  { field: 'temp_hp', type: 'integer', defaultValue: 0, note: 'This placement\'s own temporary HP.' },
  { field: 'hp_revision', type: 'integer', defaultValue: 0, note: 'Bumped by every applied health change; the optimistic-concurrency guard.' },
  { field: 'hp_request_ids', type: 'json', note: 'Recently applied health request ids, so a retried request is not applied twice.' }
]

export const MAP_TOKEN_COLLECTION = {
  collection: 'map_tokens',
  icon: 'person_pin_circle',
  note: 'Placement of a character or enemy on one map. References its source; never copies its statistics.',
  fields: [
    { field: 'world_id', type: 'integer', required: true, indexed: true },
    { field: 'map_id', type: 'uuid', required: true, indexed: true },
    { field: 'source_type', type: 'string', required: true, maxLength: 20, note: 'character | enemy' },
    { field: 'source_ref', type: 'string', required: true, note: 'entities.id, or catalogue:<packageId>:<slug>' },
    { field: 'slot_key', type: 'string', required: true, unique: true, maxLength: 512, note: 'One per (map, character) and per numbered enemy copy.' },
    { field: 'name', type: 'string', required: true, maxLength: 120 },
    { field: 'x', type: 'float', required: true },
    { field: 'y', type: 'float', required: true },
    { field: 'size', type: 'float', required: true },
    { field: 'visibility', type: 'string', required: true, maxLength: 20, note: 'world | private' },
    { field: 'layer_id', type: 'string', required: true, maxLength: 80, note: 'Creation hint; layer members win.' },
    { field: 'created_by_account_id', type: 'string', required: true },
    { field: 'created_at', type: 'timestamp', required: true },
    { field: 'updated_at', type: 'timestamp', required: true },
    ...MAP_TOKEN_HEALTH_FIELDS
  ]
}

export async function provisionMapTokenSchema(dx, log = console.log) {
  const spec = MAP_TOKEN_COLLECTION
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
  if (problems.length > 0) throw new Error(`Map token schema is incomplete:\n  ${problems.join('\n  ')}`)
}

async function main() {
  const config = resolveDirectusConfig()
  if (!config.token) throw new Error('Missing Directus token for schema migration.')
  await provisionMapTokenSchema(createDirectusClient(config))
  console.log('Map token schema is ready.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
