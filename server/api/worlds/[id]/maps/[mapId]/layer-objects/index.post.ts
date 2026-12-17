import { createLayerObject } from '../../../../../../utils/scene-layer-objects'
import { requireMapSceneWriteAccess } from '../../../../../../utils/map-visibility'
import { validateAndNormalizeLabelObject } from '../../../../../../utils/map-label-validation'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')

  if (!mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing map id' })
  }

  const principal = event.context.principal ?? null
  // Text/Labels layer pass -- was a bare requireCapability('world.scene.edit')
  // with no check that `mapId` belongs to `worldId` at all (see
  // requireMapSceneWriteAccess's own header). Fixes that gap for every
  // object type this route accepts, not only Label.
  await requireMapSceneWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => ({}))
  const layerId = String(body?.layerId || '').trim()
  let object = body?.object

  if (!layerId) {
    throw createError({ statusCode: 400, statusMessage: 'layerId is required' })
  }

  if (!object?.objectId) {
    throw createError({ statusCode: 400, statusMessage: 'object.objectId is required' })
  }

  // Text/Labels layer pass -- server-side validation for the 'label'
  // object type only. Every other objectType (image-overlay, road, ...)
  // is persisted exactly as before, unvalidated -- deliberately not
  // retrofitted here.
  if (object.objectType === 'label') {
    object = { ...object, ...validateAndNormalizeLabelObject(object) }
  }

  const created = await createLayerObject(mapId, layerId, object)

  // Text/Labels layer pass -- was previously missing entirely for every
  // object type this route accepts: a create here never told any OTHER
  // connected client to refetch, so Image Overlay/Road creates were only
  // ever caught up on that client's own next reconnect/focus, never live.
  broadcastMapVisibilityChanged(worldId, 'layer-objects')

  return { object: created }
})
