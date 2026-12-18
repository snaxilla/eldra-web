// Reorder the viewer's visible layers (bottom -> top). Positions are written
// only for layers the viewer can see, hidden layers keep their relative
// slots, and the request is rejected (409) if the revision or the visible
// set is stale. Body: { order: string[], expectedRevision: number }.
import { reorderLayers } from '../../../../../../utils/map-layer-stack'
import { buildStackViewer, requireRevision, requireStackWriteAccess } from '../../../../../../utils/map-layer-stack-access'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const principal = event.context.principal ?? null

  const mapInfo = await requireStackWriteAccess(principal, worldId, mapId)
  const body = (await readBody(event).catch(() => ({}))) || {}
  const expectedRevision = requireRevision(body.expectedRevision)

  if (!Array.isArray(body.order) || !body.order.every((id: unknown) => typeof id === 'string')) {
    throw createError({ statusCode: 400, statusMessage: 'order must be a list of layer ids' })
  }

  const { stack } = await reorderLayers(mapId, { order: body.order, expectedRevision }, buildStackViewer(principal, mapInfo))

  broadcastMapVisibilityChanged(worldId, 'layer-stack')
  return { revision: stack.revision }
})
