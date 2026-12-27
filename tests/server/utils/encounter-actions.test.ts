// Command parsing for the encounter writer (server/utils/encounter-command-parse.ts).
// The writer itself (revisions, replay, slots, authorization) is covered against a
// real Directus/Postgres in tests/integration/encounter-revisions.integration.test.ts.
import { describe, expect, it } from 'vitest'
import { parseEncounterOp } from '../../../server/utils/encounter-command-parse'

describe('parseEncounterOp', () => {
  it('rejects non-objects and unknown types', () => {
    expect(parseEncounterOp(null)).toBeNull()
    expect(parseEncounterOp([])).toBeNull()
    expect(parseEncounterOp({ type: 'explode' })).toBeNull()
  })

  it('maps the sheet\'s legacy join/leave onto add-character/remove', () => {
    expect(parseEncounterOp({ type: 'join', characterId: 'c1' })).toEqual({ type: 'add-character', characterId: 'c1' })
    expect(parseEncounterOp({ type: 'leave', characterId: 'c1' })).toEqual({ type: 'remove', characterId: 'c1' })
    expect(parseEncounterOp({ type: 'leave' })).toBeNull()
  })

  it('distinguishes a cleared initiative from an invalid one', () => {
    expect(parseEncounterOp({ type: 'set-initiative', combatantId: 'x', initiative: null })).toMatchObject({ initiative: null })
    expect(parseEncounterOp({ type: 'set-initiative', combatantId: 'x', initiative: '14' })).toMatchObject({ initiative: 14 })
    expect(parseEncounterOp({ type: 'set-initiative', combatantId: 'x', initiative: 'abc' })).toBeNull()
  })

  it('never carries a client-supplied roll event id', () => {
    const op = parseEncounterOp({ type: 'set-initiative', combatantId: 'x', initiative: 10, rollEventId: 'forged' })
    expect(op).not.toBeNull()
    expect(JSON.stringify(op)).not.toContain('forged')
  })

  it('requires the fields each command needs', () => {
    expect(parseEncounterOp({ type: 'publish', publicTitle: '  ' })).toBeNull()
    expect(parseEncounterOp({ type: 'publish', publicTitle: 'A fight' })).toEqual({ type: 'publish', publicTitle: 'A fight' })
    expect(parseEncounterOp({ type: 'move', combatantId: 'x' })).toBeNull()
    expect(parseEncounterOp({ type: 'add-token', tokenId: '' })).toBeNull()
    expect(parseEncounterOp({ type: 'start' })).toEqual({ type: 'start' })
  })
})
