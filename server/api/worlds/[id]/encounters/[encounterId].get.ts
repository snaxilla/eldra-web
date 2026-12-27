// GET /api/worlds/:id/encounters/:encounterId
// The Encounter View, projected for THIS viewer (see encounter-view.ts).
//
// AUTHORIZATION: current World read access AND per-viewer encounter
// visibility. A missing encounter, an encounter in another World, and one the
// viewer may not see are the same 404 -- existence is never confirmed. This
// route used to perform no access check at all.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../utils/authorization'
import { getEncounterView } from '../../../../utils/encounter-view'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const encounterId = String(getRouterParam(event, 'encounterId') || '')

  if (!worldId || !encounterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or encounter id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const result = await getEncounterView(principal, worldId, encounterId)
  if (!result.available) {
    throw createError({ statusCode: 404, statusMessage: 'Encounter not found in this world' })
  }
  return result
})
