// Player World Map pass. Adds `visibility` to `map_pins` -- see
// server/utils/map-visibility.ts's `isPinReadable` and
// server/utils/map-pins.ts's `listPinsForMap`/`setPinVisibility` for the
// enforcement side.
//
// SAME model, same convention as scripts/directus/alter-maps-visibility.mjs's
// `maps.visibility`: the SAME `EldraVisibility` string shape (private|
// world|public), enforced through the SAME shared policy
// (server/utils/record-visibility.ts's `mayReadRecord`) -- no new
// visibility model invented. Nullable, no default: every existing pin
// keeps `visibility === null` after this script runs, which
// `mayReadRecord`'s own `classifyVisibility` already treats as
// "legacy-empty -> 'world'" -- i.e. readable by any `world.read` holder on
// a map they can already read, EXACTLY the access every pin already has
// today. This script changes ZERO existing pin's effective visibility; a
// GM must explicitly set a pin to `'private'` (GM-only) going forward for
// anything to change. Pins have no owning Account (GM/Worldbuilder
// -authored map content, never player-owned), so a `'private'` pin is
// unconditionally Owner/GM-only -- no `owner_account_id` column is added
// here, and none is needed.
//
// Run manually: node scripts/directus/alter-map-pins-visibility.mjs
// (registered in bootstrap.mjs, per this repo's existing convention --
// safe to re-run, additive only, never run automatically).

import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const config = resolveDirectusConfig()

if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

const dx = createDirectusClient(config)
const COLLECTION = 'map_pins'

const SPEC = {
  collection: COLLECTION,
  fields: [
    {
      field: 'visibility',
      type: 'string',
      maxLength: 255,
      note: "One of: private | world | public (same model as maps.visibility). Null = legacy-empty, read as 'world' -- every existing pin's current access is unchanged until a GM explicitly sets this. A pin's own visibility narrows, never widens, past its map's own visibility -- see isPinReadable's header."
    }
  ]
}

async function alterSchema() {
  await provisionCollection(dx, SPEC, console.log, { createCollection: false })
  console.log('map_pins.visibility is ready; every existing pin keeps its current (fully visible to any world.read holder who can already read its map) access until a GM explicitly restricts it.')
}

alterSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
