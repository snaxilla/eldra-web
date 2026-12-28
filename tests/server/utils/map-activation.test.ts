// "Bring Players to Map": delivery is targeted, revalidated at delivery, never
// reaches managers or non-recipients, happens at most once per connection, and is
// never queued for replay.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  __setMapRealtimeDepsForTesting, deliverToAccounts, registerMapRealtimeClient
} from '../../../server/utils/map-realtime-bridge'
import { parseActivationAudience } from '../../../server/utils/map-activation'

vi.hoisted(() => Object.assign(globalThis as Record<string, unknown>, {
  defineEventHandler: (handler: unknown) => handler,
  createError: (input: { statusCode: number, statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))
const access: Record<string, { member: boolean, manager: boolean }> = {}

beforeEach(() => {
  for (const key of Object.keys(access)) Reflect.deleteProperty(access, key)
  __setMapRealtimeDepsForTesting({ now: () => Date.now(), resolveAccess: async (accountId) => access[accountId] ?? { member: false, manager: false } })
})

function connect(accountId: string, world = '5') {
  const named: Array<{ name: string, payload: Record<string, unknown> }> = []
  const registration = registerMapRealtimeClient({
    worldId: world, accountId, manager: false, send: () => {}, sendNamed: (name, payload) => named.push({ name, payload }), close: () => {}
  })
  return { named, registration }
}

const build = async (accountId: string) => ({ id: 'a1', for: accountId })

describe('deliverToAccounts', () => {
  it('delivers only to the named accounts, and never to a manager', async () => {
    access.p1 = { member: true, manager: false }
    access.p2 = { member: true, manager: false }
    access.gm = { member: true, manager: true }
    const p1 = connect('p1'); const p2 = connect('p2'); const gm = connect('gm')
    const delivered = await deliverToAccounts('5', new Set(['p1', 'gm']), 'map-activation', 'ev-1', build)
    expect(delivered).toBe(1)
    expect(p1.named).toHaveLength(1)
    expect(p2.named).toHaveLength(0)
    expect(gm.named).toHaveLength(0)
    for (const c of [p1, p2, gm]) c.registration.unregister()
  })

  it('a removed or demoted member is not delivered to (membership is re-checked now)', async () => {
    access.p1 = { member: false, manager: false }
    access.p3 = { member: true, manager: true } // demoted-to-nothing: now a manager
    const p1 = connect('p1'); const p3 = connect('p3')
    expect(await deliverToAccounts('5', new Set(['p1', 'p3']), 'map-activation', 'ev-2', build)).toBe(0)
    expect(p1.named.map((n) => n.name)).toEqual(['access-lost'])
    expect(p3.named).toHaveLength(0)
    p3.registration.unregister()
  })

  it('a recipient whose access to the target is gone at delivery receives nothing', async () => {
    access.p1 = { member: true, manager: false }
    const p1 = connect('p1')
    expect(await deliverToAccounts('5', new Set(['p1']), 'map-activation', 'ev-3', async () => null)).toBe(0)
    expect(p1.named).toHaveLength(0)
    p1.registration.unregister()
  })

  it('the same activation reaches a connection at most once (no replay on repeat/reconnect-style calls)', async () => {
    access.p1 = { member: true, manager: false }
    const p1 = connect('p1')
    await deliverToAccounts('5', new Set(['p1']), 'map-activation', 'ev-4', build)
    await deliverToAccounts('5', new Set(['p1']), 'map-activation', 'ev-4', build)
    expect(p1.named).toHaveLength(1)
    p1.registration.unregister()
  })

  it('a connection opened AFTER the activation receives nothing (nothing is queued)', async () => {
    access.p1 = { member: true, manager: false }
    await deliverToAccounts('5', new Set(['p1']), 'map-activation', 'ev-5', build)
    const late = connect('p1')
    expect(late.named).toHaveLength(0)
    late.registration.unregister()
  })

  it('does not cross Worlds', async () => {
    access.p1 = { member: true, manager: false }
    const other = connect('p1', '6')
    expect(await deliverToAccounts('5', new Set(['p1']), 'map-activation', 'ev-6', build)).toBe(0)
    expect(other.named).toHaveLength(0)
    other.registration.unregister()
  })
})

describe('parseActivationAudience', () => {
  it('accepts the three existing-membership audiences and rejects anything else', () => {
    expect(parseActivationAudience({ kind: 'world-players' })).toEqual({ kind: 'world-players' })
    expect(parseActivationAudience({ kind: 'campaign', campaignId: 'c' })).toEqual({ kind: 'campaign', campaignId: 'c' })
    expect(parseActivationAudience({ kind: 'party', campaignId: 'c', partyId: null })).toEqual({ kind: 'party', campaignId: 'c', partyId: null })
    expect(() => parseActivationAudience({ kind: 'everyone' })).toThrow()
    expect(() => parseActivationAudience({ kind: 'campaign' })).toThrow()
  })
})
