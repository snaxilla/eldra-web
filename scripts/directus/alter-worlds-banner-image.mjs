// Adds `banner_image` to `worlds` -- World-first sidebar header + custom
// World banner pass.
//
// Nullable `uuid` column storing the id of a `directus_files` row,
// exactly like every other "store a file reference" field in this
// codebase (e.g. world_page_presentations.background_file_id) -- a
// plain column, not a Directus-managed relation, since the app already
// does its own ownership/type validation via `/files/:id` lookups
// (world-page-presentation.ts's fileBelongsToWorld/isSupportedImageType)
// rather than relying on Directus relation enforcement.
//
// `server/utils/worlds.ts`'s WorldRecord type and
// `server/api/worlds/[id]/index.get.ts` already read this column (via
// `fields=*`) and derive `banner_image_url` from it -- that code has
// been dead/dormant (always null) because the column never existed on
// the live schema until this script runs. No app-code change is needed
// on the read side; this script is what activates it.
//
// Additive only. No existing `worlds` row is modified. A world with no
// banner set (every pre-existing world, until someone explicitly
// chooses one in World Properties) reads as `banner_image: null` ->
// `banner_image_url: null`, which the sidebar already falls back from
// (polished theme-consistent header with no image) -- see
// WorldWorkspaceSidebar.vue.
//
// DEPLOYMENT ORDER NOTE: the single-World GET route
// (server/api/worlds/[id]/index.get.ts) uses `fields=*` and degrades
// safely before this script has run -- an unset column just reads as
// undefined, resolved to `banner_image_url: null` identically to "no
// banner set" (see normalizeWorld, server/utils/worlds.ts).
//
// Every `worlds.ts` call (createWorld, getWorldById, renameWorld) ALSO
// requests `fields: '*'`, not an itemized list, for the exact same
// reason -- Directus rejects a `fields` request naming a field the
// collection's schema doesn't have yet (confirmed precedent:
// server/api/worlds/[id]/presentation/[pageKey].get.ts's own `fields: '*'`
// comment). This matters beyond the banner write itself: renameWorld
// calls getWorldById internally even for a plain name-only rename, so
// if `worlds.ts` had used an itemized field list naming `banner_image`,
// EVERY rename (and every World creation) would start failing with a
// Directus error the moment this column was added to WorldRecord/
// WORLD_FIELDS in app code -- regardless of whether a banner was ever
// submitted -- until this script had run. `worlds.ts` deliberately uses
// `fields: '*'` to avoid exactly that. Still run this script BEFORE the
// World Banner control is exposed to real users in production, since
// the WRITE side (`renameWorld`'s PATCH body) does need the column to
// exist whenever a `bannerFileId` is actually submitted.

import { createDirectusClient, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const config = resolveDirectusConfig()

if (!config.token) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

const dx = createDirectusClient(config)
const COLLECTION = 'worlds'

const SPEC = {
  collection: COLLECTION,
  fields: [
    {
      field: 'banner_image',
      type: 'uuid',
      note: 'Id of a directus_files row used as the World sidebar header banner. Null = no banner, fallback theme header shown.'
    }
  ]
}

async function alterSchema() {
  await provisionCollection(dx, SPEC, console.log, { createCollection: false })
  console.log('worlds.banner_image is ready; every existing row keeps banner_image_url === null until a banner is explicitly chosen.')
}

alterSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
