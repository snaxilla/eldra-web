// PUT /api/worlds/:id/characters/:characterId/notes
//
// A character's free-text notes -- the second V1 feature on the new
// Character Architecture, following the pattern .../inventory.put.ts
// established. A full replace of one resource, which is why PUT rather than
// POST, matching every other block-replacement route in this family:
// re-sending the same body twice leaves the character in the same state.
//
// It stores; it derives nothing. There is no field here the Rules Engine
// reads or writes.
//
// The body is normalized through the same `normalizeStoredCharacterNotes`
// the read path uses, so a client cannot write a record the reader would
// reject. Unlike ability scores or inventory, there is no bounds check that
// can actually fail here -- any string is a legal note -- so this route
// rejects only a malformed ENVELOPE (not an object at all), never a field's
// content.
//
// AUTHORIZATION: shared character-control policy (character-authorization.ts)
// -- Owner/GM retains unconditional control; a Player holding
// world.character.edit_own may edit a PC they own. NPCs and unassigned PCs
// remain Owner/GM-only.

import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { loadCharacterNotes, saveCharacterNotes } from '../../../../../utils/character-notes'
import { notesLockKey, withCharacterLock } from '../../../../../utils/character-write-lock'
import { readBaseField, staleWriteConflict } from '../../../../../utils/character-stale-write'
import { NOTES_MERGE_PATHS, mergeFields } from '../../../../../../app/lib/characters/stale-merge'
import { normalizeStoredCharacterNotes } from '../../../../../../app/lib/characters/character-notes'

export default defineCharacterWriteHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)
  const stored = normalizeStoredCharacterNotes(body)

  if (!stored) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Expected a notes record'
    })
  }

  const base = readBaseField(body, normalizeStoredCharacterNotes)

  const saved = await withCharacterLock(notesLockKey(characterId), async () => {
    if (!base) {
      await saveCharacterNotes(characterId, stored)
      return stored
    }

    const server = (await loadCharacterNotes(characterId)) ?? base
    const merged = mergeFields(base, stored, server, NOTES_MERGE_PATHS)
    if (!merged.ok) throw staleWriteConflict(merged.conflicts, server)
    await saveCharacterNotes(characterId, merged.merged)
    return merged.merged
  })

  return { stored: saved }
})
