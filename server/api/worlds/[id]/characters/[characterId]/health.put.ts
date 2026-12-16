// PUT /api/worlds/:id/characters/:characterId/health
//
// Current HP, Temporary HP, Hit Dice spent, and Death Save marks -- the
// Health System's stored half. A full replace of one resource, which is
// why PUT rather than POST, matching every other block-replacement route in
// this family: re-sending the same body twice leaves the character in the
// same state.
//
// It stores; it derives nothing. Maximum HP is never accepted here -- there
// is no field for it, because `value:hit_points.max` is derived by the
// Rules Engine (Hit Die size + Constitution modifier + level), never stored
// player data.
//
// Thin by design: parse params -> validate -> call
// server/utils/character-health.ts -> return. All persistence logic lives
// there and is tested against it.
//
// AUTHORIZATION: shared character-control policy (character-authorization.ts)
// -- Owner/GM retains unconditional control; a Player holding
// world.character.edit_own may edit a PC they own. NPCs and unassigned PCs
// remain Owner/GM-only.

import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { saveCharacterHealth } from '../../../../../utils/character-health'
import { normalizeStoredCharacterHealth } from '../../../../../../app/lib/characters/health'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)
  const stored = normalizeStoredCharacterHealth(body)

  if (!stored) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Expected a health record with currentHp, temporaryHp, hitDiceSpent, and deathSaves'
    })
  }

  const saved = await saveCharacterHealth(characterId, stored)

  return { success: true, health: saved }
})
