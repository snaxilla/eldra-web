// Reparent and/or reorder ONE object. Body: { objectId, contentType,
// toLayerId, index, expectedRevision }. The object's own row (restriction,
// audience, link, artwork, geometry) is untouched; a move that would
// BROADEN who can receive it (private layer -> Player-visible layer) needs
// Owner/GM.
import { moveObject } from '../../../../../../utils/map-layer-stack'
import { buildStackViewer, requireRevision, requireStackWriteAccess } from '../../../../../../utils/map-layer-stack-access'
import { defaultObjectCatalog } from '../../../../../../utils/map-layer-stack-objects'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'
import { isLayerContentType } from '../../../../../../../app/lib/eldra/map-layer-stack'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const principal = event.context.principal ?? null

  const body = (await readBody(event).catch(() => ({}))) || {}
  if (!isLayerContentType(body.contentType)) {
    throw createError({ statusCode: 400, statusMessage: 'Unsupported content type' })
  }
  const objectId = String(body.objectId || '')
  const toLayerId = String(body.toLayerId || '')
  if (!objectId || !toLayerId) {
    throw createError({ statusCode: 400, statusMessage: 'objectId and toLayerId are required' })
  }

  const mapInfo = await requireStackWriteAccess(principal, worldId, mapId, body.contentType)
  const expectedRevision = requireRevision(body.expectedRevision)
  const index = Number.isFinite(Number(body.index)) ? Number(body.index) : Number.MAX_SAFE_INTEGER

  const { stack, result } = await moveObject(
    mapId,
    { objectId, contentType: body.contentType, toLayerId, index, expectedRevision },
    buildStackViewer(principal, mapInfo),
    defaultObjectCatalog
  )

  broadcastMapVisibilityChanged(worldId, 'layer-stack')
  return { revision: stack.revision, fromLayerId: result?.fromLayerId ?? null }
})
