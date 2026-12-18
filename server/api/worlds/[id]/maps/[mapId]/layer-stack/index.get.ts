// The authored layer stack, filtered for the requesting principal.
//
// A viewer receives ONLY layers they may read (map -> layer gate), in the
// stack's relative bottom -> top order, with no positions/ids of hidden
// layers and no hint that any exist. The base map is not a stored layer and
// is not returned (clients add the locked bottom row). `revision` (the
// structural-edit witness) is only given to principals who can edit the
// scene -- nobody else needs it. Only Owner/GM additionally receive each
// layer's own audience override.
import { requireMapReadAccess } from '../../../../../../utils/map-visibility'
import { loadMapLayerStack, visibleLayersFor } from '../../../../../../utils/map-layer-stack'
import { buildStackViewer, canEditScene } from '../../../../../../utils/map-layer-stack-access'
import { isWorldOwnerOrGM } from '../../../../../../utils/record-visibility'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')

  if (!worldId || !mapId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or map id' })
  }

  const principal = event.context.principal ?? null
  const mapInfo = await requireMapReadAccess(principal, mapId, worldId)

  const viewer = buildStackViewer(principal, mapInfo)
  const stack = await loadMapLayerStack(mapId)
  const isGm = isWorldOwnerOrGM(principal, worldId)

  const layers = visibleLayersFor(stack.layers, viewer).map((layer) => {
    const override = mapInfo.layerVisibility?.[layer.layerId]
    return {
      layerId: layer.layerId,
      name: layer.name,
      contentType: layer.contentType,
      locked: layer.locked,
      opacity: layer.opacity,
      ...(isGm ? { audience: override === 'world' || override === 'private' ? override : null } : {})
    }
  })

  return {
    revision: canEditScene(principal, worldId) ? stack.revision : null,
    persisted: stack.persisted,
    layers
  }
})
