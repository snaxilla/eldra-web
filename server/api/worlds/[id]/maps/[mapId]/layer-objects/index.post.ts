import { createLayerObject } from '../../../../../../utils/scene-layer-objects'
import { requireMapSceneWriteAccess } from '../../../../../../utils/map-visibility'
import { validateAndNormalizeLabelObject } from '../../../../../../utils/map-label-validation'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'
import { validateAndNormalizeOverlayObject } from '../../../../../../utils/map-overlay-validation'
import { appendObjectToLayer, assertCreatableIn, loadMapLayerStack } from '../../../../../../utils/map-layer-stack'
import { buildStackViewer } from '../../../../../../utils/map-layer-stack-access'
import { contentTypeForObjectType } from '../../../../../../utils/map-layer-stack-objects'
import { deleteLayerObject } from '../../../../../../utils/scene-layer-objects'
import { isDefaultLayerId } from '../../../../../../../app/lib/eldra/map-layer-stack'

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
  const mapInfo = await requireMapSceneWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => ({}))
  const layerId = String(body?.layerId || '').trim()
  let object = body?.object

  if (!layerId) {
    throw createError({ statusCode: 400, statusMessage: 'layerId is required' })
  }

  if (!object?.objectId) {
    throw createError({ statusCode: 400, statusMessage: 'object.objectId is required' })
  }

  // Area templates have their own route (ownership, per-template visibility and
  // Player access live there); the generic route would skip all of it.
  if (String(object.objectType || '').toLowerCase() === 'area-template') {
    throw createError({ statusCode: 400, statusMessage: 'Use the area-templates route for overlays.' })
  }

  // Text/Labels layer pass -- server-side validation for the 'label'
  // object type only. Every other objectType (image-overlay, road, ...)
  // is persisted exactly as before, unvalidated -- deliberately not
  // retrofitted here.
  if (object.objectType === 'label') {
    object = { ...object, ...validateAndNormalizeLabelObject(object) }
  }

  if (object.objectType === 'image-overlay') {
    object = { ...object, ...validateAndNormalizeOverlayObject(object) }
  }

  // The destination must be a real layer this principal can see, hold this
  // content type, and be unlocked -- never silently redirected elsewhere. A
  // never-edited map's legacy bucket ids resolve against the default stack.
  const contentType = contentTypeForObjectType(object.objectType)
  const stack = await loadMapLayerStack(mapId)
  if (contentType) {
    assertCreatableIn(stack, layerId, contentType, buildStackViewer(principal, mapInfo))
  }

  const created = await createLayerObject(mapId, layerId, object)

  // Name the object in its layer's ordered members (top of the layer). Needed
  // once the map has an authored stack, or when targeting any non-legacy
  // layer; a never-edited map keeps resolving through the legacy hint.
  // All-or-nothing: if the layer vanished/changed meanwhile, the object this
  // request just created is removed again rather than landing somewhere else.
  if (contentType && (stack.persisted || !isDefaultLayerId(layerId))) {
    try {
      await appendObjectToLayer(mapId, { layerId, objectId: created.objectId, contentType })
    } catch (error) {
      await deleteLayerObject(mapId, created.objectId).catch(() => {})
      throw error
    }
  }

  broadcastMapVisibilityChanged(worldId, 'layer-objects')
  if (contentType && (stack.persisted || !isDefaultLayerId(layerId))) broadcastMapVisibilityChanged(worldId, 'layer-stack')

  return { object: created, layerId }
})
