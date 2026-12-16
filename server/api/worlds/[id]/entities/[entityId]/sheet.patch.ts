import { updateCharacterSheetForEntity } from '../../../../../utils/character-sheets'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const entityId = String(getRouterParam(event, 'entityId') || '')
  const body = await readBody(event)

  if (!worldId || !entityId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world or entity id'
    })
  }

  const principal = event.context.principal ?? null
  // Shared character-control policy -- Owner/GM retains unconditional
  // control; a Player holding world.character.edit_own may edit a PC they
  // own. NPCs and unassigned PCs remain Owner/GM-only.
  await requireCharacterControlById(principal, worldId, entityId)

  return await updateCharacterSheetForEntity(worldId, entityId, body)
})
