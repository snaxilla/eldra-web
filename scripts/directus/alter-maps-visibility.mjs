// GM-only map/layer visibility pass. Adds `visibility` and
// `layer_visibility` to `maps` -- see server/utils/map-visibility.ts for
// the enforcement side and the full rationale.
//
// `maps.visibility`: the SAME `EldraVisibility` string shape
// (private|world|public) entities/eras already use, enforced through the
// SAME shared policy (server/utils/record-visibility.ts's `mayReadRecord`)
// -- no new visibility model invented. Nullable, no default: every
// existing map keeps `visibility === null` after this script runs, which
// `mayReadRecord`'s own `classifyVisibility` already treats as
// "legacy-empty -> 'world'" -- i.e. readable by any `world.read` holder,
// EXACTLY the access every map already has today. This script changes
// ZERO existing map's effective visibility; a GM must explicitly set a
// map to `'private'` (GM-only) going forward for anything to change.
// Maps have no owning Account (unlike entities/characters), so a
// `'private'` map is unconditionally Owner/GM-only -- there is no
// "private + owned" branch for this collection, by construction (no
// `owner_account_id` column is added here, and none is needed).
//
// `maps.layer_visibility`: a nullable JSON object, `{ [layerId]:
// 'private' | 'world' | 'public' }`, for restricting SPECIFIC layers
// (today: 'pins' | 'image-overlays' | 'roads', per
// app/pages/worlds/[id]/index.vue's fixed layer set) on an otherwise
// player-visible map -- e.g. a GM-only annotation/prep layer on a map the
// players otherwise see. A layer with no entry here inherits the map's
// OWN visibility (see isLayerReadable, map-visibility.ts) -- so, like
// `visibility` above, every existing map's every layer reads exactly as
// before (fully visible to any world.read holder) until a GM explicitly
// adds an override.
//
// Run manually: node scripts/directus/alter-maps-visibility.mjs
// (registered in bootstrap.mjs, per this repo's existing convention --
// safe to re-run, additive only, never run automatically).

import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const config = resolveDirectusConfig()

if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

const dx = createDirectusClient(config)
const COLLECTION = 'maps'

const SPEC = {
  collection: COLLECTION,
  fields: [
    {
      field: 'visibility',
      type: 'string',
      maxLength: 255,
      note: "One of: private | world | public (same model as entities.visibility). Null = legacy-empty, read as 'world' -- every existing map's current access is unchanged until a GM explicitly sets this."
    },
    {
      field: 'layer_visibility',
      type: 'json',
      note: "Per-layer-id visibility override, e.g. {\"pins\": \"private\"}. A layer with no entry here inherits this map's own `visibility`. Null/empty = no overrides, every layer visible exactly as today."
    }
  ]
}

async function alterSchema() {
  await provisionCollection(dx, SPEC, console.log, { createCollection: false })
  console.log('maps.visibility / maps.layer_visibility are ready; every existing map keeps its current (fully visible to world.read) access until a GM explicitly restricts it.')
}

alterSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
