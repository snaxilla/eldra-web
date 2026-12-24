// POST /api/worlds/:id/characters/:characterId/combat
// Combat Resolution -- one attacker (`:characterId`), one action, one
// target. A POST, not a PUT: this page sends INTENT ({ actionId,
// targetCharacterId }); server/utils/character-combat.ts decides the
// outcome (reading Attack Bonus/Armor Class/Spell Save DC/save bonuses, the
// Rules Engine output each resolution needs) and returns it, matching the
// exact "PUT replaces a whole resource, POST performs an operation" split
// .../recovery.post.ts and .../rules/roll.post.ts already use.
//
// Thin by design: parse params -> validate the body shape -> call
// server/utils/character-combat.ts -> translate its result into an HTTP
// response. All resolution logic lives there and is tested against it
// directly.
//
// AUTHORIZATION: the shared character-control policy
// (character-authorization.ts) -- Owner/GM retains unconditional control; a
// Player holding world.character.edit_own may act as a PC they own. One
// check covers this request even though it mutates a DIFFERENT character
// (the target) than the one named in the URL (the attacker) -- attacking and
// damaging a target is not "editing that target's sheet," matching ordinary
// tabletop semantics, so no ownership check against the TARGET is meaningful
// to add.
//
// Only the ATTACKER's scope (the URL's `:characterId`) is pre-checked here,
// matching every sibling route's own "check the URL's own subject first"
// shape -- the TARGET's world membership is verified inside
// resolveCombatAction itself (its own getDerivedCharacter call reports
// 'target-not-found' when the target does not belong to this World),
// exactly the same as how .../recovery.post.ts trusts assembleCharacter's
// own re-check rather than duplicating it.

import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { resolveCombatAction } from '../../../../../utils/character-combat'

export default defineCharacterWriteHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)
  const actionId = typeof body?.actionId === 'string' ? body.actionId.trim() : ''
  const targetCharacterId = typeof body?.targetCharacterId === 'string' ? body.targetCharacterId.trim() : ''

  if (!actionId || !targetCharacterId) {
    throw createError({ statusCode: 400, statusMessage: 'Expected { actionId, targetCharacterId }' })
  }

  const result = await resolveCombatAction(worldId, characterId, targetCharacterId, actionId)

  if (!result.ok) {
    const statusCode =
      result.reason === 'attacker-not-found' || result.reason === 'target-not-found' ? 404
      : result.reason === 'action-not-found' ? 400
      : 409
    throw createError({ statusCode, statusMessage: result.message })
  }

  return result
})
