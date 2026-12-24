// PUT /api/worlds/:id/characters/:characterId/abilities
// Character Ability Scores -- Character Builder / Character Sheet Phase 3.
//
// A full replace of one resource, which is why PUT rather than POST --
// matching PUT /api/worlds/:id/entities/:entityId/blocks/:blockKey, the one
// other idempotent block-replacement route in this codebase. Re-sending the
// same body twice leaves the character in the same state.
//
// This is the route that makes a character created BEFORE Phase 3 (or one
// created without scores) assignable, which is what the Builder's own
// ability-editing surface (app/pages/worlds/[id]/characters/[characterId]/abilities.vue)
// posts to. It stores; it derives nothing.
//
// Thin by design: parse params -> validate -> call
// server/utils/character-ability-scores.ts -> return. All persistence logic
// lives there and is tested against it.
//
// AUTHORIZATION: shared character-control policy (character-authorization.ts)
// -- Owner/GM retains unconditional control; a Player holding
// world.character.edit_own may edit a PC they own. NPCs and unassigned PCs
// remain Owner/GM-only.

import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { saveCharacterAbilityScores } from '../../../../../utils/character-ability-scores'
import { normalizeStoredAbilityScores } from '../../../../../../app/lib/characters/ability-scores'

export default defineCharacterWriteHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)

  // Shape and bounds only -- see normalizeStoredAbilityScores' own note on
  // why a 'point-buy' record is not re-checked for point-buy legality here.
  const stored = normalizeStoredAbilityScores(body)

  if (!stored) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Ability scores must be six whole numbers (str, dex, con, int, wis, cha), each between 1 and 30'
    })
  }

  const saved = await saveCharacterAbilityScores(characterId, stored)

  return { success: true, abilityScores: saved }
})
