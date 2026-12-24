// POST /api/worlds/:id/characters/:characterId/recovery
//
// The Recovery System's one endpoint -- Apply Damage, Apply Healing, Grant
// Temporary HP, Spend Hit Die, Short Rest, Long Rest, Reset Death Saves. A
// POST rather than a PUT, matching this codebase's own "PUT replaces a
// whole resource, POST performs an operation" split -- the same shape
// POST /api/worlds/:id/rules/roll and POST /api/worlds/:id/rules/activate
// already use. `PUT .../health` still exists for direct correction (typing
// a new absolute number); this route is for the named ACTIONS, each of
// which applies a RULE (temp-then-current, capped at Maximum HP, replace-
// if-higher, ...) that a raw PUT cannot express without the player doing
// that math themselves.
//
// Thin by design: parse params -> validate the action shape -> call
// server/utils/character-recovery.ts -> translate its result into an HTTP
// response. All persistence and mutation logic lives there and is tested
// against it directly.
//
// AUTHORIZATION: the shared character-control policy
// (character-authorization.ts) -- Owner/GM retains unconditional control; a
// Player holding world.character.edit_own may apply recovery actions to a
// PC they own.

import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { createError, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../utils/character-authorization'
import { applyRecoveryAction, type RecoveryAction } from '../../../../../utils/character-recovery'

// Header Cleanup 1 correction: this array is a hand-maintained duplicate of
// RecoveryAction['type'] from character-recovery.ts, NOT derived from it --
// the `readonly RecoveryAction['type'][]` annotation only constrains each
// element to be a valid member of that union, it does not require every
// member to be listed, so TypeScript gave no warning when 'temp-hp' was
// added to character-recovery.ts's own type without also being added here.
// This was the exact request-validation boundary real-browser testing
// caught rejecting `{ type: 'temp-hp', amount }` with a 400 before it ever
// reached applyRecoveryAction/grantTemporaryHp.
const ACTION_TYPES: readonly RecoveryAction['type'][] = [
  'damage', 'heal', 'temp-hp', 'spend-hit-die', 'short-rest', 'long-rest', 'reset-death-saves'
]

function parseAction(body: unknown): RecoveryAction | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null

  const input = body as Record<string, unknown>
  const type = input.type

  if (typeof type !== 'string' || !ACTION_TYPES.includes(type as RecoveryAction['type'])) return null

  if (type === 'damage' || type === 'heal' || type === 'temp-hp') {
    const amount = typeof input.amount === 'number' ? input.amount : Number(input.amount)
    if (!Number.isFinite(amount)) return null
    return { type, amount }
  }

  return { type } as RecoveryAction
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
  const action = parseAction(body)

  if (!action) {
    throw createError({
      statusCode: 400,
      statusMessage: `Expected { type: one of ${ACTION_TYPES.join(', ')}, amount?: number }`
    })
  }

  const result = await applyRecoveryAction(worldId, characterId, action, principal!.accountId)

  if (!result.ok) {
    const statusCode =
      result.reason === 'character-not-found' ? 404
      : result.reason === 'invalid-amount' ? 400
      : 409
    throw createError({ statusCode, statusMessage: result.message })
  }

  return { success: true, health: result.health }
})
