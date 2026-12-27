// POST /api/worlds/:id/encounters/:encounterId/initiative-roll
//   { requestId, combatantId, visibility?: 'private'|'table', expectedRevision? | expectedView? }
//
// Rolls initiative for one combatant through the Roll Service and records the
// result on the combatant in the SAME revision commit (see
// server/utils/encounter-initiative.ts). The client never supplies a modifier,
// a total, an encounter tag or a roll id; the server resolves and links them.
//
// Who may: Owner/GM for any combatant; a Player only for a PC they currently
// control and only while its initiative is unset (enforced by the canonical
// writer before anything is rolled).
import { createError, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import { defineCharacterWriteHandler } from '../../../../../utils/character-change-scope'
import { rollEncounterInitiative } from '../../../../../utils/encounter-initiative'
import { loadCurrentEncounter } from '../../../../../utils/encounter-persistence'
import { buildEncounterView, mayViewEncounter } from '../../../../../utils/encounter-view'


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
  requireCapability(principal, 'world.roll.execute', { kind: 'world', worldId })

  const body = (await readBody(event).catch(() => ({}))) as Record<string, unknown> | null
  for (const field of ['total', 'dice', 'seed', 'results', 'modifier', 'modifiers', 'bonus', 'expression', 'rollEventId', 'encounterId', 'metadata']) {
    if (body && Object.prototype.hasOwnProperty.call(body, field)) {
      throw createError({ statusCode: 400, statusMessage: `'${field}' may not be supplied by the client -- the server decides it` })
    }
  }
  const combatantId = typeof body?.combatantId === 'string' ? body.combatantId : ''
  if (!combatantId) throw createError({ statusCode: 400, statusMessage: 'combatantId is required' })
  if (body?.visibility !== undefined && body.visibility !== 'private' && body.visibility !== 'table') {
    throw createError({ statusCode: 400, statusMessage: "visibility must be 'private' or 'table'" })
  }
  const expectedRevision = body?.expectedRevision === undefined ? undefined : Number(body.expectedRevision)

  const result = await rollEncounterInitiative(principal, worldId, encounterId, {
    requestId: typeof body?.requestId === 'string' ? body.requestId : '',
    combatantId,
    // Fail closed: Private unless the caller asked for Table.
    visibility: body?.visibility === 'table' ? 'table' : 'private',
    ...(expectedRevision !== undefined && Number.isFinite(expectedRevision) ? { expectedRevision } : {}),
    ...(typeof body?.expectedView === 'string' ? { expectedView: body.expectedView } : {})
  })

  if (!result.ok) {
    let fresh: unknown
    if (result.status === 409) {
      try {
        const current = await loadCurrentEncounter(worldId, encounterId)
        if (current && mayViewEncounter(principal, worldId, current)) fresh = await buildEncounterView(principal, worldId, current)
      } catch { /* the 409 is still the answer */ }
    }
    throw createError({ statusCode: result.status, statusMessage: result.message, data: { code: result.code, ...(fresh ? { encounter: fresh } : {}) } })
  }

  return {
    ok: true as const,
    replayed: result.replayed,
    roll: result.roll ?? null,
    encounter: await buildEncounterView(principal, worldId, result.current)
  }
})
