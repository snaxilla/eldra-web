// Place a Quick Overlay. Body: { shape, x, y, radiusMeters | widthMeters+heightMeters,
// labelText?, displayUnit?, color?, fillOpacity?, visibility?, layerId? }.
import { createAreaTemplate } from '../../../../../../utils/map-area-templates'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const body = (await readBody(event).catch(() => ({}))) || {}
  const result = await createAreaTemplate(principal, worldId, mapId, body)
  broadcastMapVisibilityChanged(worldId, 'area-templates')
  return result
})
