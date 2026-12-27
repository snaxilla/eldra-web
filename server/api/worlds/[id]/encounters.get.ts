// GET /api/worlds/:id/encounters
// The encounters THIS viewer may see, each with its current status -- what the
// roster window's encounter picker lists. Managers see every encounter;
// everyone else sees only published ones (the generic record-visibility policy
// on the entity AND the encounter's own `published` flag). Never exposes a
// GM-only encounter's title, status or existence.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { can, requireCapability } from '../../../utils/authorization'
import { listEncounterSummaries } from '../../../utils/encounter-view'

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

  return {
    canManage: can(principal, 'world.session.run', { kind: 'world', worldId }),
    encounters: await listEncounterSummaries(principal, worldId)
  }
})
