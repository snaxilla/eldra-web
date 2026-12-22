// Per-placement enemy health. Adds max_hp, current_hp, temp_hp, hp_revision and
// hp_request_ids to the existing `map_tokens` collection. Additive only: every
// field is nullable or defaulted, so existing placements keep working and
// stay UNINITIALIZED (no HP is invented) until a GM sets them.
//
//   node scripts/directus/alter-map-tokens-enemy-health.mjs
//
// Run BEFORE deploying the application version that places enemies with health
// (registered in bootstrap.mjs after create-map-tokens-schema.mjs). Safe to
// repeat. Older application code ignores these fields.
import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'
import { MAP_TOKEN_HEALTH_FIELDS } from './create-map-tokens-schema.mjs'

const config = resolveDirectusConfig()
if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

provisionCollection(createDirectusClient(config), { collection: 'map_tokens', fields: MAP_TOKEN_HEALTH_FIELDS }, console.log, { createCollection: false })
  .then(() => console.log('map_tokens enemy-health fields are ready; existing placements stay uninitialized until a GM sets their HP.'))
  .catch((error) => {
    console.error(error?.message || String(error))
    process.exit(1)
  })
