// Read-gated identically to .../sheet.post.ts (same underlying function,
// same "ensure exists, then return it for display" job) -- see that
// route's own header for why this is a READ-visibility check, never the
// character-control policy. Previously had NO authorization check
// whatsoever beyond the global "must be authenticated" middleware -- any
// Eldra account, member of this World or not, could read any character's
// sheet. Closed here for consistency with its sibling, not because a live
// caller was found depending on the old behavior (none was).
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { safeEnsureCharacterSheetForEntity } from '../../../../../utils/character-sheet-safe'
import { fetchCharacterVisibilityRecord } from '../../../../../utils/character-assembly'
import { mayReadRecord } from '../../../../../utils/record-visibility'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const entityId = String(getRouterParam(event, 'entityId') || '')

  if (!worldId || !entityId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world or entity id'
    })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const visibilityRecord = await fetchCharacterVisibilityRecord(worldId, entityId)
  if (!visibilityRecord || !mayReadRecord(principal, visibilityRecord)) {
    throw createError({ statusCode: 404, statusMessage: 'Character not found in this world' })
  }

  return await safeEnsureCharacterSheetForEntity(worldId, entityId)
})
