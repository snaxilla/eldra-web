// Provisions the Map Layer Stack collections (map_layer_stacks, map_stack_layers).
// Additive and idempotent -- safe to run on every deploy via bootstrap.mjs.
// Creates nothing that changes an existing map's behaviour: a map with no
// stack row renders the default stack (see app/lib/eldra/map-layer-stack.ts).
//
// Separate manual step (NOT run by bootstrap): the least-privilege runtime
// role, scripts/directus/create-eldra-map-stack-writer-role.mjs.

import { MAP_LAYER_STACK_COLLECTIONS } from './lib/map-layer-stack-schema-spec.mjs'
import { createDirectusClient, findSchemaProblems, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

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
  // An existing field is never altered by provisioning, so verify the live
  // schema really matches the spec (unique keys, NOT NULL) instead of assuming.
  const problems = []
  for (const spec of MAP_LAYER_STACK_COLLECTIONS) problems.push(...await findSchemaProblems(dx, spec))
  if (problems.length) {
    for (const problem of problems) console.error(`Schema problem: ${problem}`)
    process.exit(1)
  }
  console.log('Map Layer Stack schema is ready. (The legacy map_layers collection is never touched.)')
} catch (error) {
  console.error(error?.message || String(error))
  process.exit(1)
}
