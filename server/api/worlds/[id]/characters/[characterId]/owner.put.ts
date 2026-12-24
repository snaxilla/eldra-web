// PUT /api/worlds/:id/characters/:characterId/owner -- assign or reassign
// a Player Character's owner to a real, active Eldra Account.
//
// AUTHORIZATION, now TWO alternative capabilities, matching
// .../index.delete.ts's own established dual-capability pattern exactly:
//   - `platform.character.manage` (platform-scoped) -- a Platform Admin
//     may reassign regardless of the current owner or their own World
//     role, unchanged from before this task.
//   - `world.character.edit_any` (world-scoped) -- this World's own
//     Owner/GM may now also assign/transfer ownership of an eligible PC
//     within their own World, without needing any platform grant. The
//     underlying service (assignCharacterOwner) is reused completely
//     unchanged -- it already independently re-verifies the target
//     Account is a current member of THIS World via `membershipExists`,
//     regardless of which capability let the caller in.
// Either is sufficient; neither is required in addition to the other.
import { defineCharacterWriteHandler, markCharacterChanged } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { can, requireCapability } from '../../../../../utils/authorization'
import { assignCharacterOwner } from '../../../../../utils/character-ownership'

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

  const body = await readBody(event).catch(() => ({}))
  const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : ''

  if (!accountId) {
    throw createError({ statusCode: 400, statusMessage: 'accountId is required' })
  }

  const result = await assignCharacterOwner(worldId, characterId, accountId, principal.accountId)
  // Ownership decides who may read/control a private character: watchers
  // are re-authorized on delivery, so a former owner is told access was lost.
  markCharacterChanged(characterId, 'access')

  return result
})
