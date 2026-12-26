// Remove one Quick Overlay. Nothing else is touched: no token, character,
// spell resource or other overlay.
import { removeAreaTemplate } from '../../../../../../utils/map-area-templates'
import { broadcastMapVisibilityChanged } from '../../../../../../utils/map-realtime-bridge'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  const templateId = String(getRouterParam(event, 'templateId') || '')
  await removeAreaTemplate(principal, worldId, mapId, templateId)
  broadcastMapVisibilityChanged(worldId, 'area-templates')
  return { success: true }
})
