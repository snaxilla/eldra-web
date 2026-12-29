// The Party rail must never look like "no Party" because a read failed or is
// still in flight: an outage keeps the last roster and says so, a refusal clears
// it, a stale saved choice is forgotten, and a new account starts empty.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { isRailDenial, useMapTokens } from '../../app/composables/useMapTokens'

const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)
vi.stubGlobal('ref', ref)

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value) },
  removeItem: (key: string) => { store.delete(key) }
})

const context = (key: string) => ({ campaignId: key.split(':')[0], campaignName: 'Emberfall', key, partyId: key.split(':')[1] || null, partyName: 'Lanterns' })
const rail = (over: Record<string, unknown> = {}) => ({
  isManager: true,
  contexts: [context('c1:p1'), context('c1:p2')],
  selectedKey: 'c1:p1',
  members: [{ entityId: 'e1', name: 'Yani', imageUrl: '', summary: '', canPlace: true }],
  ...over
})
const failure = (statusCode: number) => Object.assign(new Error(`HTTP ${statusCode}`), { statusCode })

function setup() {
  return useMapTokens(ref('w1'), ref('m1'))
}

beforeEach(() => store.clear())
afterEach(() => fetchMock.mockReset())

describe('Party rail read state', () => {
  it('starts as loading, not as an empty Party', () => {
    const tokens = setup()
    expect(tokens.railStatus.value).toBe('loading')
    expect(tokens.rail.value.contexts).toEqual([])
  })

  it('a successful read is ready', async () => {
    fetchMock.mockResolvedValueOnce(rail())
    const tokens = setup()
    await tokens.loadRail()
    expect(tokens.railStatus.value).toBe('ready')
    expect(tokens.rail.value.members).toHaveLength(1)
  })

  it('an outage (5xx, Directus under pressure, offline) keeps the last roster and the manager flag', async () => {
    fetchMock.mockResolvedValueOnce(rail())
    const tokens = setup()
    await tokens.loadRail()
    for (const error of [failure(503), failure(500), new Error('offline')]) {
      fetchMock.mockRejectedValueOnce(error)
      await tokens.loadRail()
      expect(tokens.railStatus.value).toBe('error')
      expect(tokens.rail.value.members).toHaveLength(1)
      expect(tokens.rail.value.isManager).toBe(true)
    }
  })

  it('a failed first read is an error, never a silent empty roster', async () => {
    fetchMock.mockRejectedValueOnce(failure(503))
    const tokens = setup()
    await tokens.loadRail()
    expect(tokens.railStatus.value).toBe('error')
  })

  it('a refusal (signed out, removed from the World) clears what was shown', async () => {
    fetchMock.mockResolvedValueOnce(rail())
    const tokens = setup()
    await tokens.loadRail()
    fetchMock.mockRejectedValueOnce(failure(403))
    await tokens.loadRail()
    expect(tokens.railStatus.value).toBe('error')
    expect(tokens.rail.value.members).toEqual([])
    expect(tokens.rail.value.contexts).toEqual([])
  })

  it('a refused FIRST read is a failure, never a ready empty rail (the rail stayed hidden)', async () => {
    fetchMock.mockRejectedValueOnce(failure(403))
    const tokens = setup()
    await tokens.loadRail()
    expect(tokens.railStatus.value).toBe('error')
  })

  it('a stale saved choice is forgotten so the selector asks again', async () => {
    fetchMock.mockResolvedValueOnce(rail({ selectedKey: '', members: [] }))
    const tokens = setup()
    // A choice saved earlier that the server no longer offers.
    await tokens.selectContext('c9:gone')
    expect(fetchMock.mock.calls[0]![1]).toEqual({ query: { context: 'c9:gone' } })
    expect(store.has('eldra:party-context:w1')).toBe(false)
    expect(tokens.rail.value.selectedKey).toBe('')
    expect(tokens.rail.value.contexts).toHaveLength(2)
  })

  it('a valid saved choice is kept', async () => {
    fetchMock.mockResolvedValueOnce(rail())
    const tokens = setup()
    await tokens.selectContext('c1:p1')
    expect(store.get('eldra:party-context:w1')).toBe('c1:p1')
  })

  it('a reset (account switch) drops the previous roster and ignores an in-flight read', async () => {
    fetchMock.mockResolvedValueOnce(rail())
    const tokens = setup()
    await tokens.loadRail()
    let resolve!: (value: unknown) => void
    fetchMock.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    const pending = tokens.loadRail()
    tokens.resetRail()
    resolve(rail({ members: [{ entityId: 'old', name: 'Old', imageUrl: '', summary: '', canPlace: true }] }))
    await pending
    expect(tokens.rail.value.members).toEqual([])
    expect(tokens.railStatus.value).toBe('loading')
  })

  it('classifies refusals and outages', () => {
    expect(isRailDenial(failure(401))).toBe(true)
    expect(isRailDenial(failure(404))).toBe(true)
    expect(isRailDenial(failure(503))).toBe(false)
    expect(isRailDenial(new Error('offline'))).toBe(false)
  })
})
