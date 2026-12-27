// POST /api/worlds/:id/encounters/:encounterId/actions
//   { requestId, expectedRevision?, expectedView?, type, ...fields }
//
// The ONE command route for the encounter tracker. Every writer -- the roster
// window, the map context menu, and the Character Sheet's Join/Leave and
// Conditions panel -- comes through here and therefore through the single
// canonical writer (server/utils/encounter-actions.ts).
//
// Thin by design: parse -> call the writer -> translate. Authorization,
// idempotency, stale-write detection and the active-encounter limit all live
// in (and are tested against) that writer.
//
// `join` / `leave` are the Character Sheet's existing action names; they are
// accepted here and mapped onto add-character / remove so that surface keeps
// working unchanged.
//
// A failure carries `data.code`; a 409 also carries the caller's FRESH view in
// `data.encounter` so the client can recover without a second round trip.
import { createError, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { applyEncounterCommand } from '../../../../../utils/encounter-actions'
import { parseEncounterOp } from '../../../../../utils/encounter-command-parse'
import { loadCurrentEncounter } from '../../../../../utils/encounter-persistence'
import { buildEncounterView, mayViewEncounter } from '../../../../../utils/encounter-view'

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export default defineCharacterWriteHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const encounterId = String(getRouterParam(event, 'encounterId') || '')
  if (!worldId || !encounterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or encounter id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  // Players submit their own initiative; the writer decides everything finer.
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const body = await readBody(event)
  const op = parseEncounterOp(body)
  if (!op) {
    throw createError({ statusCode: 400, statusMessage: 'Unrecognized or incomplete encounter command' })
  }
  const input = body as Record<string, unknown>
  const expectedRevision = input.expectedRevision === undefined ? undefined : num(input.expectedRevision)

  const result = await applyEncounterCommand(principal, worldId, encounterId, {
    requestId: str(input.requestId),
    ...(expectedRevision !== undefined && expectedRevision !== null ? { expectedRevision } : {}),
    ...(str(input.expectedView) ? { expectedView: str(input.expectedView) } : {}),
    op
  })

  if (!result.ok) {
    let fresh: unknown = undefined
    if (result.status === 409) {
      try {
        const current = await loadCurrentEncounter(worldId, encounterId)
        if (current && mayViewEncounter(principal, worldId, current)) fresh = await buildEncounterView(principal, worldId, current)
      } catch { /* the 409 itself is still the answer */ }
    }
    throw createError({
      statusCode: result.status,
      statusMessage: result.message,
      data: { code: result.code, ...(fresh ? { encounter: fresh } : {}) }
    })
  }

  return {
    ok: true as const,
    replayed: result.replayed,
    changed: result.changed,
    encounter: await buildEncounterView(principal, worldId, result.current)
  }
})
