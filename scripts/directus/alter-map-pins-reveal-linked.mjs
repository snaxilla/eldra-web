// Pin "Reveal linked map and article with this pin" setting. Adds one nullable
// boolean to `map_pins`: `reveal_linked_content`.
//
// Transition: NULL (every existing pin) is read as OFF, so an existing pin keeps
// its pin-only reveal behavior until a GM explicitly turns the setting on. New
// pins are created with the value `true` by the application.
//
// Additive and idempotent. Run manually (registered in bootstrap.mjs):
//   node scripts/directus/alter-map-pins-reveal-linked.mjs
// The application tolerates the column not existing yet (the setting is simply
// unavailable and Reveal stays pin-only), so deploy order is not a hazard.

import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const config = resolveDirectusConfig()

if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

const dx = createDirectusClient(config)

const SPEC = {
  collection: 'map_pins',
  fields: [
    {
      field: 'reveal_linked_content',
      type: 'boolean',
      note: 'When true, a GM Reveal to Players also reveals this pin\'s directly linked map and article. NULL (legacy pins) = off.'
    }
  ]
}

provisionCollection(dx, SPEC, console.log, { createCollection: false })
  .then(() => console.log('map_pins.reveal_linked_content is ready; existing pins keep pin-only reveal until a GM enables it.'))
  .catch((error) => {
    console.error(error?.message || String(error))
    process.exit(1)
  })
