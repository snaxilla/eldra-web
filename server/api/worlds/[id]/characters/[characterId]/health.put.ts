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

import { healthLockKey, withCharacterLock } from '../../../../../utils/character-write-lock'
import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { loadCharacterHealth, saveCharacterHealth } from '../../../../../utils/character-health'
import { readBaseField, staleWriteConflict } from '../../../../../utils/character-stale-write'
import { HEALTH_MERGE_PATHS, mergeFields } from '../../../../../../app/lib/characters/stale-merge'
import { normalizeStoredCharacterHealth } from '../../../../../../app/lib/characters/health'

export default defineCharacterWriteHandler(async (event) => {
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

  const base = readBaseField(body, normalizeStoredCharacterHealth)

  const saved = await withCharacterLock(healthLockKey(characterId), async () => {
    if (!base) return saveCharacterHealth(characterId, stored)

    // Stale-view protection: only the fields this client actually changed
    // relative to the record it was looking at are applied.
    const server = (await loadCharacterHealth(characterId)) ?? base
    const merged = mergeFields(base, stored, server, HEALTH_MERGE_PATHS)
    if (!merged.ok) throw staleWriteConflict(merged.conflicts, server)
    return saveCharacterHealth(characterId, merged.merged)
  })

  return { success: true, health: saved }
})
