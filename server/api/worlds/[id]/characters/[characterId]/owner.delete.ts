// DELETE /api/worlds/:id/characters/:characterId/owner -- unassigns a
// Player Character's owner, leaving it Unassigned.
//
// AUTHORIZATION: `platform.character.manage` OR `world.character.edit_any`,
// matching owner.put.ts's own dual-capability widening exactly -- this
// World's own Owner/GM may now also unassign ownership of an eligible PC
// within their own World.
import { defineCharacterWriteHandler, markCharacterChanged } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam } from 'h3'
import { can, requireCapability } from '../../../../../utils/authorization'
import { unassignCharacterOwner } from '../../../../../utils/character-ownership'

export default defineCharacterWriteHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id or character id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }

  const authorized =
    can(principal, 'platform.character.manage', { kind: 'platform' }) ||
    can(principal, 'world.character.edit_any', { kind: 'world', worldId })

  if (!authorized) {
    requireCapability(principal, 'world.character.edit_any', { kind: 'world', worldId }) // always throws -- reuses its 403 message shape
  }

  const result = await unassignCharacterOwner(worldId, characterId, principal.accountId)
  markCharacterChanged(characterId, 'access')

  return result
})
