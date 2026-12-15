// Custom Pin Artwork Sizing pass. Adds `artwork_adjustment` to
// `map_pins` -- see app/lib/eldra/map-pin-styles.ts's
// MapPinArtworkAdjustment for the stored shape and
// resolveMapPinMarkerArtworkAdjustment for the inherit-vs-override
// precedence this field participates in.
//
// Nullable JSON object. Null/absent (every existing pin, after this
// script runs) means "inherit the Marker Style's own shared default" --
// this script changes ZERO existing pin's effective rendering. A
// non-null value means this pin has its OWN zoom/position/trim,
// independent of whatever its Marker Style's shared default is or later
// becomes.
//
// Run manually: node scripts/directus/alter-map-pins-artwork-adjustment.mjs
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
      field: 'artwork_adjustment',
      type: 'json',
      note: 'Per-pin override of { zoom, offsetX, offsetY, trim } for this pin\'s custom artwork. Null/absent = inherit the Marker Style\'s own shared default -- see app/lib/eldra/map-pin-styles.ts.'
    }
  ]
}

async function alterSchema() {
  await provisionCollection(dx, SPEC, console.log, { createCollection: false })
  console.log('map_pins.artwork_adjustment is ready; every existing pin keeps inheriting its Marker Style\'s shared default until a GM explicitly overrides it.')
}

alterSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
