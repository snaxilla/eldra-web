// Per-map scale calibration. Adds four nullable fields to `maps`:
//
//   scale_meters_per_unit  decimal  metres of real distance per ONE canonical map
//                                  unit (one pixel of the map's original image,
//                                  x right / y down -- the space pins, roads,
//                                  labels and tokens use; identical for tiled and
//                                  untiled maps). The single source of truth.
//                                  numeric(28,18), NOT float: Directus creates
//                                  `float` as single-precision `real` (~7 digits).
//                                  Directus returns numerics as strings; the app parses.
//   scale_display_unit     string  ft | m | km | mi -- the unit the calibrator
//                                  used; display preference only.
//   scale_extent_width     float   the map's canonical width when calibrated.
//   scale_extent_height    float   the map's canonical height when calibrated.
//                                  (Extent lets the app notice a replaced image
//                                  of a different size instead of mis-measuring.)
//
// ADDITIVE and idempotent. Every existing map keeps all four = null, which the
// app reads as "Map scale not set" -- no scale is assumed for any existing map.
// No data is backfilled; nothing is dropped or altered. Reads/writes go through
// the existing Directus service token (server/utils/map-scale.ts); no new role,
// grant or runtime DB URL.
//
// ROLLOUT ORDER: run this BEFORE deploying the app version that reads the
// fields. GET /api/worlds/:id/maps requests them by name and Directus answers
// 403 ("no permission ... or it does not exist") for an unknown field, which
// would fail the whole map list. An OLDER app running against the migrated
// schema is unaffected (it never names the fields). See
// .github/docs/architecture/map-scale-and-measure.md.
//
// Run manually: node scripts/directus/alter-maps-scale.mjs
// (registered in bootstrap.mjs; never run automatically).

import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const config = resolveDirectusConfig()

if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

const dx = createDirectusClient(config)

const COLLECTION = 'maps'
const SCALE_FIELD = 'scale_meters_per_unit'

// The three fields the shared helper can express. (The helper deliberately has
// no `decimal` type, so the scale itself is created below.)
const SPEC = {
  collection: COLLECTION,
  fields: [
    { field: 'scale_display_unit', type: 'string', maxLength: 8, note: 'ft | m | km | mi -- the unit the scale was calibrated in (display preference).' },
    { field: 'scale_extent_width', type: 'float', note: "The map's canonical width (original-image pixels) when the scale was calibrated." },
    { field: 'scale_extent_height', type: 'float', note: "The map's canonical height (original-image pixels) when the scale was calibrated." }
  ]
}

async function ensureScaleField() {
  try {
    const existing = await dx(`/fields/${COLLECTION}/${SCALE_FIELD}`)
    const type = existing?.data?.type
    console.log(`Field exists: ${COLLECTION}.${SCALE_FIELD} (${type})`)
    if (type !== 'decimal') {
      console.warn(`WARNING: ${COLLECTION}.${SCALE_FIELD} is '${type}', not 'decimal' -- a 'float' is single-precision and rounds the scale to ~7 digits. Drop the (empty) field and re-run this script.`)
    }
    return
  } catch (error) {
    if (error?.status !== 404 && error?.status !== 403) throw error
  }

  await dx(`/fields/${COLLECTION}`, {
    method: 'POST',
    body: JSON.stringify({
      field: SCALE_FIELD,
      type: 'decimal',
      meta: {
        collection: COLLECTION,
        field: SCALE_FIELD,
        interface: 'input',
        display: 'raw',
        hidden: false,
        readonly: false,
        width: 'half',
        required: false,
        note: 'Metres of real distance per one canonical map unit (one original-image pixel). null = no scale set. numeric(28,18): Directus creates float as single-precision.'
      },
      schema: {
        name: SCALE_FIELD,
        table: COLLECTION,
        data_type: 'numeric',
        numeric_precision: 28,
        numeric_scale: 18,
        is_nullable: true,
        default_value: null
      }
    })
  })
  console.log(`Created field: ${COLLECTION}.${SCALE_FIELD}`)
}

ensureScaleField()
  .then(() => provisionCollection(dx, SPEC, console.log, { createCollection: false }))
  .then(() => console.log('maps scale fields are ready; every existing map keeps "Map scale not set" until an editor calibrates it.'))
  .catch((error) => {
    console.error(error?.message || String(error))
    process.exit(1)
  })
