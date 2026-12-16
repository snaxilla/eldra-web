// Shared character-control authorization policy -- Eldra 2.0 character
// ownership slice (.github/docs/architecture/ownership-and-permissions.md
// Phase 4). Every character-mutation route in this codebase used to require
// `world.character.edit_any` unconditionally (see the now-stale "entity
// ownership is not tracked yet" comment repeated across abilities.put.ts,
// health.put.ts, resources.put.ts, inventory.put.ts, notes.put.ts,
// choices.put.ts, spellcasting.put.ts, cast.post.ts, and the legacy
// sheet.*/sheet/*.ts family) -- ownership (`entities.owner_account_id`,
// server/utils/character-ownership.ts) has since landed, so this module
// turns the already-declared-but-unchecked `world.character.edit_own`
// capability into a real authorization decision.
//
// THE POLICY, IN ORDER:
//   1. No principal -> never.
//   2. Owner/GM (world.character.edit_any) -> always, unchanged from today
//      -- reuses record-visibility.ts's own `isWorldOwnerOrGM` so this
//      branch stays byte-identical to the read-side's existing Owner/GM
//      bypass, not a re-derived parallel check.
//   3. NPCs ('npc'/'npc_sheet', anything character-ownership.ts's own
//      `isOwnableCharacterEntityType` rejects) -> never via edit_own. NPC
//      ownership remains unsupported; only Owner/GM (branch 2) or
//      world.npc.manage (checked separately by the few routes that use it)
//      may touch one.
//   4. Unowned ("unassigned") PCs -> never via edit_own -- Owner/GM
//      (branch 2) is the only path, matching record-visibility.ts's own
//      "unowned private -- Owner/GM only" read-side rule.
//   5. Owned PC, owner matches the acting principal, and the principal
//      holds world.character.edit_own in this World -> yes.
//   6. Anything else (someone else's PC) -> never.
//
// WHAT THIS DELIBERATELY DOES NOT DO: broaden delete. Every delete route
// keeps its own existing edit_any/npc.manage/platform.character.manage
// check untouched -- owning a PC never implies the right to delete it.
import { createError } from 'h3'
import type { Principal } from './authorization'
import { can, requireCapability } from './authorization'
import { isWorldOwnerOrGM, mayReadRecord } from './record-visibility'
import { isOwnableCharacterEntityType } from './character-ownership'
import { dxFetch } from './entity-factory'
import { fetchCharacterVisibilityRecord } from './character-assembly'

export type CharacterAuthContext = {
  entityId: string
  worldId: string
  entityType: string
  ownerAccountId: string | null
}

// Owner/GM branch, factored out so it can also be used standalone by
// callers (e.g. World-scoped ownership-management routes) that need to
// know "is this principal this World's Owner/GM" without a character in
// hand yet.
export function isCharacterManager(principal: Principal | null, worldId: string): boolean {
  return isWorldOwnerOrGM(principal, worldId)
}

export function canControlCharacter(
  principal: Principal | null,
  character: Pick<CharacterAuthContext, 'worldId' | 'entityType' | 'ownerAccountId'>
): boolean {
  if (!principal) return false
  if (isCharacterManager(principal, character.worldId)) return true
  if (!isOwnableCharacterEntityType(character.entityType)) return false
  if (!character.ownerAccountId) return false
  if (String(character.ownerAccountId) !== String(principal.accountId)) return false
  return can(principal, 'world.character.edit_own', { kind: 'world', worldId: character.worldId })
}

export function requireCharacterControl(
  principal: Principal | null,
  character: Pick<CharacterAuthContext, 'worldId' | 'entityType' | 'ownerAccountId'>
): void {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  if (!canControlCharacter(principal, character)) {
    throw createError({ statusCode: 403, statusMessage: 'You do not have permission to modify this character' })
  }
}

// Loads the fields the policy above needs, and performs the same
// "worldId arrives from the URL and is not self-authorizing" scope check
// every mutation route already made by hand (ownership-and-permissions.md
// §9.4) -- now with entity_type/owner_account_id added to the fields list
// so callers get one fetch instead of two.
export async function loadCharacterAuthContext(worldId: string, entityId: string): Promise<CharacterAuthContext> {
  const entityRes: any = await dxFetch(`/items/entities/${entityId}?fields=id,world_id,entity_type,owner_account_id`)
  const entity = entityRes?.data || null

  if (!entity || String(entity.world_id) !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: 'Character not found in this world' })
  }

  return {
    entityId: String(entity.id),
    worldId: String(entity.world_id),
    entityType: String(entity.entity_type || ''),
    ownerAccountId: entity.owner_account_id != null ? String(entity.owner_account_id) : null
  }
}

// The one-call replacement for every route's old
// "requireCapability(edit_any) then scope-check fetch" pair: loads the
// character, verifies it belongs to this World (404 if not), and throws
// 401/403 if this principal may not control it. Returns the loaded context
// so callers that need entityType for their own logic (e.g. NPC-vs-PC
// branching) don't have to fetch it again.
export async function requireCharacterControlById(
  principal: Principal | null,
  worldId: string,
  entityId: string
): Promise<CharacterAuthContext> {
  const context = await loadCharacterAuthContext(worldId, entityId)
  requireCharacterControl(principal, context)
  return context
}

// READ-SIDE counterpart to requireCharacterControlById, for the several
// sheet/* GET (and one SSE) routes discovered to have NO authorization
// check at all: world.read on this World, then the existing read-visibility
// policy (record-visibility.ts's mayReadRecord) -- never "must control the
// character," which would wrongly turn every read-only viewer (another
// Player looking at a teammate's sheet, a Worldbuilder, an Observer) into
// a 403. Byte-identical in shape to sheet.post.ts/sheet.get.ts's own
// inline read-gate, factored out here so the sheet/* family (and any
// future caller) shares one implementation instead of five copies.
export async function requireCharacterReadById(
  principal: Principal | null,
  worldId: string,
  entityId: string
): Promise<void> {
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const visibilityRecord = await fetchCharacterVisibilityRecord(worldId, entityId)
  if (!visibilityRecord || !mayReadRecord(principal, visibilityRecord)) {
    throw createError({ statusCode: 404, statusMessage: 'Character not found in this world' })
  }
}
