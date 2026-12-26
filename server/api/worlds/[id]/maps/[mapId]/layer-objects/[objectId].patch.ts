import { getLayerObject, updateLayerObject } from '../../../../../../utils/scene-layer-objects'
import { requireMapSceneWriteAccess } from '../../../../../../utils/map-visibility'
import { validateAndNormalizeLabelObject } from '../../../../../../utils/map-label-validation'
import { validateAndNormalizeOverlayObject } from '../../../../../../utils/map-overlay-validation'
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

  const patch = (await readBody(event).catch(() => ({}))) || {}

  // Text/Labels layer pass -- validation needs the object AS IT WOULD
  // EXIST after this patch is applied (a patch can touch geometry,
  // properties, or style independently, and each must still be valid
  // together), not just the raw patch body in isolation. Reads the
  // existing object once here purely to compute that candidate;
  // updateLayerObject below still performs its own (identical, pure)
  // merge against the real existing row -- this never diverges from it
  // because both merges are the same deterministic
  // `{...existing, ...patch}` over the same inputs.
  const existing = await getLayerObject(mapId, objectId)
  if (!existing) {
    throw createError({ statusCode: 404, statusMessage: 'Layer object not found' })
  }

  if (String(existing.object.objectType || '').toLowerCase() === 'area-template' || String((patch as any).objectType || '').toLowerCase() === 'area-template') {
    throw createError({ statusCode: 400, statusMessage: 'Use the area-templates route for overlays.' })
  }

  const candidate = { ...existing.object, ...patch, objectId: existing.object.objectId }

  if (candidate.objectType === 'label') {
    Object.assign(patch, validateAndNormalizeLabelObject(candidate))
  }

  // Overlays: validate the object AS IT WOULD EXIST (geometry + file + style
  // together). A pure move/resize patch only carries geometry, but the
  // merged candidate must still be a valid overlay; the stored fields the
  // patch did not touch are re-normalized from the merge, never trusted.
  if (candidate.objectType === 'image-overlay') {
    const validated = validateAndNormalizeOverlayObject(candidate)
    Object.assign(patch, validated)
  }

  const updated = await updateLayerObject(mapId, objectId, patch)

  // Text/Labels layer pass -- see index.post.ts's identical comment.
  broadcastMapVisibilityChanged(worldId, 'layer-objects')

  return { object: updated }
})
