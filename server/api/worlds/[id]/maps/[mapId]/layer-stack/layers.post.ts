// Create a layer. Authoring only: the body can carry a name, a content type
// and an optional "place above" layer id -- nothing about audience (shared
// audience stays Owner/GM-only via layer-visibility.post.ts), so this route
// cannot be used to widen or narrow who can see anything.
import { createLayer } from '../../../../../../utils/map-layer-stack'
import { buildStackViewer, requireStackWriteAccess } from '../../../../../../utils/map-layer-stack-access'
import { defaultObjectCatalog } from '../../../../../../utils/map-layer-stack-objects'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'
import { isLayerContentType } from '../../../../../../../app/lib/eldra/map-layer-stack'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const principal = event.context.principal ?? null

  const body = (await readBody(event).catch(() => ({}))) || {}
  const contentType = isLayerContentType(body.contentType) ? body.contentType : null
  const mapInfo = await requireStackWriteAccess(principal, worldId, mapId, contentType)

  const above = typeof body.aboveLayerId === 'string' && body.aboveLayerId ? body.aboveLayerId : null
  const viewer = buildStackViewer(principal, mapInfo)
  if (above && !viewer.canSeeLayer(above)) {
    throw createError({ statusCode: 404, statusMessage: 'Layer not found' })
  }

  const { stack, result } = await createLayer(
    mapId,
    { name: body.name, contentType: body.contentType, aboveLayerId: above },
    defaultObjectCatalog
  )

  broadcastMapVisibilityChanged(worldId, 'layer-stack')
  return { layerId: result, revision: stack.revision }
})
