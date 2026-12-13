// GM Visibility Controls pass. Whole-map hide/reveal -- "Visible to
// players" vs. "GM only" -- the existing GM map settings page's own new
// control (app/pages/worlds/[id]/maps.vue). Gated at Owner/GM
// (server/utils/map-visibility.ts's requireMapVisibilityWriteAccess),
// not world.map.edit -- see that function's own header for why.
import { requireMapVisibilityWriteAccess } from '../../../../../utils/map-visibility'
import { setMapVisibility, type WritableMapVisibility } from '../../../../../utils/map-data'

const WRITABLE_VISIBILITY_VALUES: readonly WritableMapVisibility[] = ['world', 'private']

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')

  if (!worldId || !mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or map id' })
  }

  const principal = event.context.principal ?? null
  await requireMapVisibilityWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => ({}))
  const visibility = String(body?.visibility || '')

  if (!WRITABLE_VISIBILITY_VALUES.includes(visibility as WritableMapVisibility)) {
    throw createError({ statusCode: 400, statusMessage: "visibility must be 'world' or 'private'" })
  }

  const result = await setMapVisibility(mapId, visibility as WritableMapVisibility)

  return { success: true, mapId, visibility: result.visibility }
})
