// Move, resize, restyle, hide or reveal one Quick Overlay.
import { updateAreaTemplate } from '../../../../../../utils/map-area-templates'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const templateId = String(getRouterParam(event, 'templateId') || '')
  const body = (await readBody(event).catch(() => ({}))) || {}
  const result = await updateAreaTemplate(principal, worldId, mapId, templateId, body)
  broadcastMapVisibilityChanged(worldId, 'area-templates')
  return result
})
