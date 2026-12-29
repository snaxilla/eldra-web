// GET /api/worlds/:id/characters/:characterId/summary
// The Map inspector's read-only character summary.
//
// AUTHORIZATION is the sheet's own READ policy, checked BEFORE any assembly
// (requireCharacterReadById: world.read, then mayReadRecord's visibility/
// ownership rule). A denied character answers the same 404 a missing one does,
// never a 403 that would confirm it exists. Being on the map, holding a token,
// being in a Party, or knowing the id grants nothing by itself.
//
// The payload is a minimised projection (no notes, inventory, spells or
// relationships). Status mapping mirrors assembly.get.ts: only "not found" is a
// 404; a missing catalogue selection is a 200 with available:false.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCharacterReadById } from '../../../../../utils/character-authorization'
import { getCharacterMapSummary } from '../../../../../utils/character-map-summary'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')
  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  await requireCharacterReadById(event.context.principal ?? null, worldId, characterId)

  const result = await getCharacterMapSummary(worldId, characterId)
  if (!result.available && result.reason === 'character-not-found') {
    throw createError({ statusCode: 404, statusMessage: 'Character not found in this world' })
  }
  if (!result.available && result.reason === 'resource-persistence-unavailable') {
    throw createError({ statusCode: 503, statusMessage: 'Character details are temporarily unavailable' })
  }
  return result
})
