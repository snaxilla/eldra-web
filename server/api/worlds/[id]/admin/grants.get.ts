// GET /api/worlds/:id/admin/grants?targetEntityId=...
//
// What the grant workflow can offer for ONE character: which inventory model it
// uses and which currency denominations (with labels) its ruleset declares.
// Read-only; same capability as issuing a grant.
import { requireCapability } from '../../../../utils/authorization'
import { resolveHoldingsModel } from '../../../../utils/character-v2-holdings'
import { currencyDenominationsForSystem } from '../../../../../app/lib/characters/holdings'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const targetEntityId = String(getQuery(event).targetEntityId || '').trim()
  if (!worldId || !targetEntityId) {
    throw createError({ statusCode: 400, statusMessage: 'World id and target entity id are required' })
  }

  const principal = event.context.principal ?? null
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  requireCapability(principal, 'world.grant.issue', { kind: 'world', worldId })

  const holder = await resolveHoldingsModel(worldId, targetEntityId)
  if (holder.model === 'legacy') {
    // The legacy sheet stores coin as three named inventory rows.
    return {
      model: 'legacy',
      name: holder.name,
      currencies: ['Gold', 'Silver', 'Copper'].map(label => ({ id: label, label, unit: label }))
    }
  }
  return {
    model: 'v2',
    name: holder.name,
    currencies: currencyDenominationsForSystem(holder.systemKey).map(({ id, label, unit, units }) => ({ id, label, unit, units }))
  }
})
