// PATCH /api/worlds/:id/map-pin-settings  { pinTypes?, markerStyles?, pinColors? }
// Owner/GM management of a World's editable Pin Types, Marker Styles, and
// pin color palette (Map Pin Configuration pass). Gated by the same
// `world.settings.edit` capability as the GM theme ("World settings,"
// Owner/GM only) -- reused rather than `world.character.edit_any` since
// this is a settings/catalog write, not a pin audience/visibility write.
// Logic lives in server/utils/map-pin-settings.ts.
//
// Broadcasts 'pin-settings' on success -- the existing scope-only SSE
// bridge (server/utils/map-realtime-bridge.ts, same one
// map-pins/[pinId]/visibility.post.ts already uses) -- so every already
// -connected client (an open Player map, another open GM's settings panel
// or pin editor) refetches this catalog without a manual page refresh.
// Carries no catalog content itself, matching that bridge's own "bare
// invalidation signal" contract.

import { requireCapability } from '../../../utils/authorization'
import { broadcastMapVisibilityChanged } from '../../../utils/map-realtime-bridge'
import {
  parseMapPinSettingsPatch,
  saveMapPinSettings
} from '../../../utils/map-pin-settings'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.settings.edit', { kind: 'world', worldId })

  const patch = parseMapPinSettingsPatch(await readBody(event))
  const result = await saveMapPinSettings(worldId, patch)

  broadcastMapVisibilityChanged(worldId, 'pin-settings')

  return result
})
