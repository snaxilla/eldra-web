// Player World Map closeout pass. Adds `pin_default_visibility` to `maps`
// -- see server/utils/map-visibility.ts's `isPinReadable` for the
// enforcement side and server/api/worlds/[id]/maps/[mapId]/pin-default-visibility.post.ts
// for the write side.
//
// SAME model, same convention as `maps.visibility`/`map_pins.visibility`:
// the SAME `EldraVisibility` string shape (private|world|public), enforced
// through the SAME shared policy (server/utils/record-visibility.ts's
// `mayReadRecord`) -- no new visibility model invented. Nullable, no
// default: every existing map keeps `pin_default_visibility === null`
// after this script runs, which `isPinReadable` treats as "no map-level
// default -- fall through to the legacy-empty-means-'world' rule," i.e.
// EXACTLY the access every pin already has today. This script changes
// ZERO existing map's effective pin access; a GM must explicitly set this
// to `'private'` for anything to change -- and even then, only pins with
// no explicit visibility of their OWN are affected (a pin's own override,
// once set, always wins over this map-level default).
//
// This is what lets "set the default for pins to GM Only in one action"
// work: instead of a GM having to privatize every existing/future pin on
// a map one at a time, flipping this ONE field hides every pin that has
// never had its own visibility explicitly set, while a pin the GM then
// individually reveals (map_pins.visibility = 'world') stays revealed
// regardless of this default.
//
// Run manually: node scripts/directus/alter-maps-pin-default-visibility.mjs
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
      field: 'pin_default_visibility',
      type: 'string',
      maxLength: 255,
      note: "One of: private | world (null = no map-level default, legacy-empty-means-'world' applies as today). A pin with no visibility of its OWN inherits this value; a pin's own explicit visibility always overrides it. Lets a GM hide every not-yet-individually-set pin on a map in one action without touching each pin."
    }
  ]
}

async function alterSchema() {
  await provisionCollection(dx, SPEC, console.log, { createCollection: false })
  console.log('maps.pin_default_visibility is ready; every existing map keeps its current (every pin fully visible to any world.read holder who can already read the map) access until a GM explicitly restricts it.')
}

alterSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
