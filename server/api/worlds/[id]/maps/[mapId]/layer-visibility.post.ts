// GM Visibility Controls pass. Per-object hide/reveal for an individual
// overlay or road, on a map that otherwise stays visible -- the "layer
// editor" (MapImageOverlayEditor.vue / MapRoadEditor.vue) control. The
// key is the object's OWN `objectId`, not the shared Scene-layer bucket
// id ('image-overlays'/'roads') every overlay/road on a map shares --
// see server/utils/map-visibility.ts's header for why that distinction
// matters (keying on the bucket id could only ever hide or reveal every
// overlay, or every road, together). Gated at Owner/GM, same as
// visibility.post.ts and for the identical reason.
//
// Player World Map live updates pass: broadcasts a bare
// map-visibility-changed signal (scope 'layer-objects') after a successful
// write -- see visibility.post.ts's own identical comment.
import { requireMapVisibilityWriteAccess } from '../../../../../utils/map-visibility'
import { setMapLayerVisibility, type WritableMapVisibility } from '../../../../../utils/map-data'
import { broadcastMapVisibilityChanged } from '../../../../../utils/map-realtime-bridge'

const WRITABLE_VISIBILITY_VALUES: readonly WritableMapVisibility[] = ['world', 'private']

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')

  if (!worldId || !mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or map id' })
  }

  const principal = event.context.principal ?? null
  const info = await requireMapVisibilityWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => ({}))
  const objectId = String(body?.objectId || '').trim()

  if (!objectId) {
    throw createError({ statusCode: 400, statusMessage: 'objectId is required' })
  }

  // null/undefined/'' clears the override -- the object then inherits
  // the map's own visibility, exactly like every object that has never
  // had an override set.
  const raw = body?.visibility
  const visibility = raw === null || raw === undefined || raw === '' ? null : String(raw)

  if (visibility !== null && !WRITABLE_VISIBILITY_VALUES.includes(visibility as WritableMapVisibility)) {
    throw createError({ statusCode: 400, statusMessage: "visibility must be 'world', 'private', or null to inherit" })
  }

  const result = await setMapLayerVisibility(
    mapId,
    objectId,
    visibility as WritableMapVisibility | null,
    info.layerVisibility
  )

  broadcastMapVisibilityChanged(worldId, 'layer-objects')

  return { success: true, mapId, objectId, layerVisibility: result.layerVisibility }
})
