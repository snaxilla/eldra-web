// PUT /api/worlds/:id/characters/:characterId/spellcasting
//
// Known/prepared spells and expended slot counts -- the Spellcasting
// System's stored half. A full replace of one resource, which is why PUT
// rather than POST, matching .../inventory.put.ts and .../health.put.ts:
// re-sending the same body twice leaves the character in the same state.
//
// It stores; it derives nothing. Spellcasting Ability, Spell Save DC, Spell
// Attack Bonus, and Spell Slot progression are never accepted here -- there
// is no field for any of them, because all four are Rules Engine output
// (packages/eldra-dnd5e-2024/definitions.json's `spellcasting` category).
//
// Thin by design: parse params -> validate -> call
// server/utils/character-spellcasting.ts -> return. All persistence logic
// lives there and is tested against it.
//
// Spell references are deliberately NOT verified against the catalogue here
// -- mirrors .../inventory.put.ts's own reasoning exactly: an unresolvable
// reference is already a first-class, displayed state (`status: 'missing'`),
// and rejecting the write would make the sheet unsavable whenever a pack is
// mid-repin.
//
// AUTHORIZATION: shared character-control policy (character-authorization.ts)
// -- Owner/GM retains unconditional control; a Player holding
// world.character.edit_own may edit a PC they own. NPCs and unassigned PCs
// remain Owner/GM-only.

import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { saveCharacterSpellcasting } from '../../../../../utils/character-spellcasting'
import { normalizeStoredSpellcasting } from '../../../../../../app/lib/characters/spellcasting'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)
  const stored = normalizeStoredSpellcasting(body)

  if (!stored) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Expected a spellcasting record with a `spells` array'
    })
  }

  const saved = await saveCharacterSpellcasting(characterId, stored)

  return { success: true, spellcasting: saved }
})
