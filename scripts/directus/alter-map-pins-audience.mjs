// Selective pin reveals pass. Adds `visibility_account_ids` to
// `map_pins` -- see app/lib/eldra/map-pin-audience.ts for the stored
// shape and server/utils/map-visibility.ts's `isPinReadable` for the
// enforcement side.
//
// Pairs with the PRE-EXISTING `map_pins.visibility` column
// (scripts/directus/alter-map-pins-visibility.mjs), which this pass
// extends with one new value, 'specific', alongside its existing
// 'world' | 'private' | null vocabulary -- no previously-written pin's
// meaning changes; only a GM explicitly choosing "Specific Players"
// going forward ever writes 'specific' or populates this column.
//
// Nullable JSON array of Eldra Account ids, meaningful ONLY when
// `visibility === 'specific'` -- the pin is then readable by exactly
// those Accounts (plus Owner/GM, who read every pin regardless). Every
// existing pin keeps `visibility_account_ids === null` after this script
// runs, which has no effect at all while `visibility` is anything other
// than 'specific' -- this script changes ZERO existing pin's effective
// visibility.
//
// Run manually: node scripts/directus/alter-map-pins-audience.mjs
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
      field: 'visibility_account_ids',
      type: 'json',
      note: "Eldra Account ids this pin is revealed to, meaningful only when visibility === 'specific'. Null/empty = no one but Owner/GM (until the GM adds someone) -- see app/lib/eldra/map-pin-audience.ts."
    }
  ]
}

async function alterSchema() {
  await provisionCollection(dx, SPEC, console.log, { createCollection: false })
  console.log('map_pins.visibility_account_ids is ready; every existing pin is unaffected until a GM explicitly chooses "Specific Players" for it.')
}

alterSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
