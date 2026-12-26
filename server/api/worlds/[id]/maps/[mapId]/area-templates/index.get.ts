// The area templates (Quick Overlays) this viewer may see on a map.
import { listAreaTemplates } from '../../../../../../utils/map-area-templates'

export default defineEventHandler(async (event) => {
  const principal = event.context.principal ?? null
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  return { templates: await listAreaTemplates(principal, worldId, mapId) }
})
