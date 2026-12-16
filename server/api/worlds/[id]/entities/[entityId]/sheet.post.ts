// This route's real job is "ensure a sheet row exists, then return it for
// display" -- an idempotent read with a lazy-materialization side effect,
// not a mutation of existing player data. It is the Character Sheet page's
// primary data loader on every visit (app/pages/worlds/[id]/entities/
// [entityId]/sheet.vue's useAsyncData), so gating it on edit permission
// (as a first attempt at this task did) would deny ordinary READ-ONLY
// viewing to anyone who is not this character's owner or this World's
// Owner/GM -- a teammate glancing at another player's sheet, a
// Worldbuilder, an Observer. Authorization here is therefore the same
// READ-visibility check assembly.get.ts already uses (world.read +
// mayReadRecord), never the character-control policy; every actual WRITE
// in this family (sheet.patch.ts, sheet/*.post.ts, etc.) requires
// character-control independently and remains the real gate on mutation.
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { safeEnsureCharacterSheetForEntity } from '../../../../../utils/character-sheet-safe'
import { fetchCharacterVisibilityRecord } from '../../../../../utils/character-assembly'
import { mayReadRecord } from '../../../../../utils/record-visibility'
import { canControlCharacter, isCharacterManager } from '../../../../../utils/character-authorization'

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

  const result = await safeEnsureCharacterSheetForEntity(worldId, entityId)

  const permissions = {
    isOwner: Boolean(visibilityRecord.ownerAccountId) && visibilityRecord.ownerAccountId === principal.accountId,
    canManage: isCharacterManager(principal, worldId),
    canEdit: canControlCharacter(principal, {
      worldId,
      entityType: visibilityRecord.entityType,
      ownerAccountId: visibilityRecord.ownerAccountId
    })
  }

  return { ...result, permissions }
})
