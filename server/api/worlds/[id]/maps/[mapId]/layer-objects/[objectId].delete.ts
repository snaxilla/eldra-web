import { deleteLayerObject, getLayerObject } from '../../../../../../utils/scene-layer-objects'
import { requireMapSceneWriteAccess } from '../../../../../../utils/map-visibility'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const objectId = String(getRouterParam(event, 'objectId') || '')

  if (!mapId || !objectId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing map id or object id' })
  }

  const principal = event.context.principal ?? null
  // Text/Labels layer pass -- see index.post.ts's identical comment.
  await requireMapSceneWriteAccess(principal, worldId, mapId)

  const existing = await getLayerObject(mapId, objectId)
  if (existing && String(existing.object.objectType || '').toLowerCase() === 'area-template') {
    throw createError({ statusCode: 400, statusMessage: 'Use the area-templates route for overlays.' })
  }

  await deleteLayerObject(mapId, objectId)

  // Text/Labels layer pass -- see index.post.ts's identical comment.
  broadcastMapVisibilityChanged(worldId, 'layer-objects')

  return { success: true }
})
