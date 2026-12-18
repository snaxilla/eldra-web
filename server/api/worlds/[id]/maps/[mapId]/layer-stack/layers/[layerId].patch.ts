// Rename / lock / opacity for ONE layer. Only those three fields are read
// from the body (everything else, including any audience-looking field, is
// ignored), and only those fields are written, so this can never overwrite a
// concurrent reorder, another field, or the layer's audience.
import { updateLayerProperties } from '../../../../../../../utils/map-layer-stack'
import { buildStackViewer, requireStackWriteAccess } from '../../../../../../../utils/map-layer-stack-access'
import { broadcastMapVisibilityChanged } from '../../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const layerId = String(getRouterParam(event, 'layerId') || '')
  const principal = event.context.principal ?? null

  const mapInfo = await requireStackWriteAccess(principal, worldId, mapId)
  // A layer this principal cannot see is indistinguishable from a missing one.
  if (!buildStackViewer(principal, mapInfo).canSeeLayer(layerId)) {
    throw createError({ statusCode: 404, statusMessage: 'Layer not found' })
  }

  const body = (await readBody(event).catch(() => ({}))) || {}
  await updateLayerProperties(mapId, layerId, { name: body.name, locked: body.locked, opacity: body.opacity })

  broadcastMapVisibilityChanged(worldId, 'layer-stack')
  return { success: true }
})
