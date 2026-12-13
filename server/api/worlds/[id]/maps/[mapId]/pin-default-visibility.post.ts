// Player World Map closeout pass. The ONE-ACTION "default pins to GM
// Only" control -- lets a GM hide every pin on an otherwise
// player-visible map that has never had its own visibility explicitly
// set, without touching each pin individually. A pin the GM has already
// revealed/hidden on its own keeps that value regardless of this write
// (see server/utils/map-visibility.ts's `isPinReadable`). Gated at
// Owner/GM (requireMapVisibilityWriteAccess), same as visibility.post.ts
// and layer-visibility.post.ts and for the identical reason.
//
// Broadcasts scope 'pins' after a successful write -- this changes the
// EFFECTIVE visibility of every pin with no override, so any Player
// currently on this World's map page must re-fetch pins exactly as if
// an individual pin's visibility had changed.
import { requireMapVisibilityWriteAccess } from '../../../../../utils/map-visibility'
import { setMapPinDefaultVisibility, type WritableMapVisibility } from '../../../../../utils/map-data'
import { broadcastMapVisibilityChanged } from '../../../../../utils/map-realtime-bridge'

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

  const result = await setMapPinDefaultVisibility(mapId, visibility as WritableMapVisibility)

  broadcastMapVisibilityChanged(worldId, 'pins')

  return { success: true, mapId, pinDefaultVisibility: result.pinDefaultVisibility }
})
