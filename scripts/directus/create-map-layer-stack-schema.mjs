// Provisions the Map Layer Stack collections (map_layer_stacks, map_layers).
// Additive and idempotent -- safe to run on every deploy via bootstrap.mjs.
// Creates nothing that changes an existing map's behaviour: a map with no
// stack row renders the default stack (see app/lib/eldra/map-layer-stack.ts).
//
// Separate manual step (NOT run by bootstrap): the least-privilege runtime
// role, scripts/directus/create-eldra-map-stack-writer-role.mjs.

import { MAP_LAYER_STACK_COLLECTIONS } from './lib/map-layer-stack-schema-spec.mjs'
import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const config = resolveDirectusConfig()

if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

const dx = createDirectusClient(config)

try {
  for (const spec of MAP_LAYER_STACK_COLLECTIONS) {
    await provisionCollection(dx, spec, console.log)
  }
  console.log('Map Layer Stack schema is ready.')
} catch (error) {
  console.error(error?.message || String(error))
  process.exit(1)
}
