// POST /api/worlds/:id/characters/:characterId/actions/consume
// D&D 2024 Character Rules Phase 2A.2 -- RESOURCE ACTION CONSUMPTION
// FOUNDATION. The one HTTP entry point proving
// server/utils/character-resource-actions.ts's authority end-to-end; see
// that module's own header for the full scope/authority/race-limitation
// reasoning. Thin by design, matching every sibling route in this family.

import { defineCharacterWriteHandler } from '../../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../../utils/character-authorization'
import { consumeActionResourceCosts, type ConsumeActionCostFailureReason } from '../../../../../../utils/character-resource-actions'

const STATUS_BY_REASON: Record<ConsumeActionCostFailureReason, number> = {
  'character-not-found': 404,
  'no-catalogue-selection': 409,
  'rules-unconfigured': 409,
  'rules-broken': 409,
  'unknown-action': 404,
  'unresolved-cost-resource': 409,
  'resource-not-acquired': 403,
  'insufficient-resource': 409,
  // CHARACTER MECHANICS PHASE A5, Checkpoint 1 -- the atomic batch write
  // itself can now fail independently of every structural/eligibility
  // check above (a misconfigured/unreachable persistence layer, or a
  // genuine last-moment race the pre-check could not see).
  'resource-persistence-failure': 502,
  // PRODUCTION CACHE-COHERENCY HOTFIX -- the `resources` block's own
  // authoritative Postgres read failed before any cost was even resolved.
  'resource-persistence-unavailable': 502
}

export default defineCharacterWriteHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body = await readBody(event)
  const actionId = typeof body?.actionId === 'string' ? body.actionId.trim() : ''
  if (!actionId) {
    throw createError({ statusCode: 400, statusMessage: 'Expected { actionId: string }' })
  }

  const result = await consumeActionResourceCosts(worldId, characterId, actionId)
  if (!result.ok) {
    throw createError({ statusCode: STATUS_BY_REASON[result.reason], statusMessage: result.message })
  }

  return { success: true, consumed: result.consumed }
})
