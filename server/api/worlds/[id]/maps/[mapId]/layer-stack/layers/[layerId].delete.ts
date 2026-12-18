// Delete a layer. Never silent: an empty layer is removed; a non-empty one
// needs `disposition` = { kind: 'move', toLayerId } or
// { kind: 'delete', confirmObjectIds: [...] } naming exactly the objects the
// user confirmed. Media files and linked World entities are never touched.
import { deleteLayer, loadMapLayerStack } from '../../../../../../../utils/map-layer-stack'
import { buildStackViewer, requireRevision, requireStackWriteAccess } from '../../../../../../../utils/map-layer-stack-access'
import { defaultObjectCatalog } from '../../../../../../../utils/map-layer-stack-objects'
import { broadcastMapVisibilityChanged } from '../../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const layerId = String(getRouterParam(event, 'layerId') || '')
  const principal = event.context.principal ?? null

  const body = (await readBody(event).catch(() => ({}))) || {}
  const expectedRevision = requireRevision(body.expectedRevision)

  // Pin layers need the pin capability too (their objects are map pins).
  const stack = await loadMapLayerStack(mapId)
  const contentType = stack.layers.find((layer) => layer.layerId === layerId)?.contentType ?? null
  const mapInfo = await requireStackWriteAccess(principal, worldId, mapId, contentType)
  const viewer = buildStackViewer(principal, mapInfo)

  const raw = body.disposition
  const disposition = raw?.kind === 'move' && typeof raw.toLayerId === 'string'
    ? { kind: 'move' as const, toLayerId: raw.toLayerId }
    : raw?.kind === 'delete' && Array.isArray(raw.confirmObjectIds)
      ? { kind: 'delete' as const, confirmObjectIds: raw.confirmObjectIds.map((id: unknown) => String(id)) }
      : null

  const result = await deleteLayer(mapId, { layerId, expectedRevision, disposition }, viewer, defaultObjectCatalog)

  broadcastMapVisibilityChanged(worldId, 'layer-stack')
  if (result.deletedObjectIds.length) broadcastMapVisibilityChanged(worldId, 'layer-objects')
  if (result.deletedObjectIds.length && contentType === 'pins') broadcastMapVisibilityChanged(worldId, 'pins')

  return {
    revision: result.stack.revision,
    movedObjectIds: result.movedObjectIds,
    deletedObjectIds: result.deletedObjectIds.filter((id) => !result.failedObjectIds.includes(id)),
    failedObjectIds: result.failedObjectIds
  }
})
