// Parses an encounter command body into a typed op (or null). Pure.
// `join` / `leave` are the Character Sheet's existing action names; they map
// onto add-character / remove so that surface keeps working unchanged.
import type { EncounterOp } from './encounter-actions'

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function target(input: Record<string, unknown>) {
  const combatantId = str(input.combatantId)
  const characterId = str(input.characterId)
  return { ...(combatantId ? { combatantId } : {}), ...(characterId ? { characterId } : {}) }
}

export function parseEncounterOp(body: unknown): EncounterOp | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const input = body as Record<string, unknown>
  const type = str(input.type)
  const t = target(input)
  const hasTarget = Boolean(t.combatantId || t.characterId)

  switch (type) {
    case 'join': case 'add-character': {
      if (!str(input.characterId)) return null
      if (input.initiative === undefined) return { type: 'add-character', characterId: str(input.characterId) }
      const initiative = num(input.initiative)
      return initiative === null ? null : { type: 'add-character', characterId: str(input.characterId), initiative }
    }
    case 'add-token': return str(input.tokenId) ? { type: 'add-token', tokenId: str(input.tokenId) } : null
    case 'add-party': return typeof input.partyKey === 'string' ? { type: 'add-party', partyKey: input.partyKey } : null
    case 'leave': case 'remove': return hasTarget ? { type: 'remove', ...t } : null
    case 'set-initiative': {
      if (!hasTarget) return null
      const value = input.initiative === null ? null : num(input.initiative)
      if (input.initiative !== null && value === null) return null
      return { type: 'set-initiative', initiative: value, ...t }
    }
    case 'move': {
      const toIndex = num(input.toIndex)
      return str(input.combatantId) && toIndex !== null ? { type: 'move', combatantId: str(input.combatantId), toIndex } : null
    }
    case 'sort': case 'start': case 'pause': case 'resume': case 'end': case 'reopen':
    case 'advance': case 'previous': case 'unpublish':
      return { type }
    case 'set-title': return str(input.title).trim() ? { type, title: str(input.title) } : null
    case 'publish': return str(input.publicTitle).trim() ? { type, publicTitle: str(input.publicTitle) } : null
    case 'set-map': return str(input.mapId) ? { type, mapId: str(input.mapId) } : null
    case 'apply-condition': {
      const conditionId = str(input.conditionId)
      if (!hasTarget || !conditionId) return null
      const source = str(input.source) || undefined
      if (input.duration === undefined) return { type, conditionId, ...t, ...(source ? { source } : {}) }
      if (input.duration === null) return { type, conditionId, duration: null, ...t, ...(source ? { source } : {}) }
      const duration = num(input.duration)
      return duration === null ? null : { type, conditionId, duration, ...t, ...(source ? { source } : {}) }
    }
    case 'remove-condition': {
      const conditionInstanceId = str(input.conditionInstanceId)
      return hasTarget && conditionInstanceId ? { type, conditionInstanceId, ...t } : null
    }
    case 'tick-condition': {
      const conditionInstanceId = str(input.conditionInstanceId)
      const delta = num(input.delta)
      return hasTarget && conditionInstanceId && delta !== null ? { type, conditionInstanceId, delta, ...t } : null
    }
    default: return null
  }
}
