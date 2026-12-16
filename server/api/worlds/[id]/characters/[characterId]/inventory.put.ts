// PUT /api/worlds/:id/characters/:characterId/inventory
//
// What a character carries -- the first V1 feature on the new Character
// Architecture. A full replace of one resource, which is why PUT rather than
// POST, matching .../abilities.put.ts and .../choices.put.ts: re-sending the
// same body twice leaves the character in the same state.
//
// It stores; it derives nothing. No weight, no carrying capacity, no armour
// class, no attunement limit -- every one of those is Rules Engine output
// and every one is this migration's explicit non-goal.
//
// ---------------------------------------------------------------------------
// NORMALIZED, NOT TRUSTED
// ---------------------------------------------------------------------------
// The body goes through the same `normalizeStoredInventory` the read path
// uses, so a client cannot write a record the reader would reject -- the
// failure mode that leaves a player with an inventory that saves and then
// reads back empty.
//
// Item references are deliberately NOT verified against the catalogue here.
// An unresolvable reference is already a first-class, displayed state
// (`status: 'missing'`), because a GM can unbind a Content Pack at any time
// and a character must survive it. Rejecting the write would make the sheet
// unsavable whenever a pack is mid-repin, which is worse than storing a
// reference that currently shows as unavailable.
//
// AUTHORIZATION: shared character-control policy (character-authorization.ts)
// -- Owner/GM retains unconditional control; a Player holding
// world.character.edit_own may edit a PC they own. NPCs and unassigned PCs
// remain Owner/GM-only.

import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { saveCharacterInventory } from '../../../../../utils/character-inventory'
import { normalizeStoredInventory } from '../../../../../../app/lib/characters/inventory'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)
  const stored = normalizeStoredInventory(body)

  if (!stored) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Expected an inventory record with an `items` array'
    })
  }

  await saveCharacterInventory(characterId, stored)

  return { stored }
})
