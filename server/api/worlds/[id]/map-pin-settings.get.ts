// GET /api/worlds/:id/map-pin-settings
// The World's editable Pin Types, Marker Styles, and pin color palette
// (Map Pin Configuration pass). Readable by every World member, including
// a Player/Observer: whoever can see this World's pins needs this catalog
// to resolve a pin's icon/color/label, not just whoever can edit it. Logic
// lives in server/utils/map-pin-settings.ts.

import { requireCapability } from '../../../utils/authorization'
import { loadMapPinSettings } from '../../../utils/map-pin-settings'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  return await loadMapPinSettings(worldId)
})
