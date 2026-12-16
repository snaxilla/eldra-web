// GET /api/worlds/:id/characters/:characterId/progression
// Character Progression Phase 1A -- reads this character's current
// progression state (which class levels it has, and the resulting total
// character level) for the Game Admin Level Manager's own "CURRENT" display.
//
// Closeout pass -- the comment that used to be here ("no capability check,
// matching GET .../derived/.../actions/.../assembly's own shared
// precedent") described an actual gap, not a deliberate design:
// assembly.get.ts has since been corrected to require `world.read` +
// the read-visibility policy (see that route's own header). This route
// now matches that correction instead of the stale precedent.
// `resolveCurrentProgression` -> `assembleCharacter` already correctly
// verifies the resolved character's own `world_id` matches the requested
// World (character-assembly.ts, "character-not-found" otherwise) -- that
// check is unchanged; this adds the separate, previously-missing check of
// WHO may ask at all. The Level Manager panel itself stays hidden
// client-side for anyone without `world.character.edit_any` (unchanged);
// this is the read-side floor every other Sheet-reading route already has.

import { createError, defineEventHandler, getRouterParam } from 'h3'
import { resolveCurrentProgression, statusForProgressionFailure } from '../../../../../utils/character-progression-plan'
import { requireCharacterReadById } from '../../../../../utils/character-authorization'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterReadById(principal, worldId, characterId)

  const result = await resolveCurrentProgression(worldId, characterId)

  if (!result.ok) {
    throw createError({ statusCode: statusForProgressionFailure(result.reason), statusMessage: result.message })
  }

  return { ok: true, ...result.state }
})
