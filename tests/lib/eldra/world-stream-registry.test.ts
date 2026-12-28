// One shared World stream per tab: a second subscriber (the map page next to the
// workspace's activation handler) must not open a second connection.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __setWorldStreamDepsForTesting, subscribeToWorldStream, worldStreamListenerCount } from '../../../app/lib/eldra/world-stream-registry'
import type { MapVisibilityStreamEvent } from '../../../app/composables/useWorldMapVisibilityStream'

class FakeSource {
  static all: FakeSource[] = []
  closed = false
  handlers = new Map<string, Array<(e: { data?: string }) => void>>()
  constructor(public url: string) { FakeSource.all.push(this) }
  addEventListener(name: string, fn: (e: { data?: string }) => void) { this.handlers.set(name, [...(this.handlers.get(name) ?? []), fn]) }
  close() { this.closed = true }
  fire(name: string, data?: unknown) { for (const fn of this.handlers.get(name) ?? []) fn({ data: data === undefined ? undefined : JSON.stringify(data) }) }
}

let visible = true
const visibilityHandlers = new Set<() => void>()
const fireVisibility = () => { for (const handler of [...visibilityHandlers]) handler() }
function install() {
  FakeSource.all = []
  __setWorldStreamDepsForTesting({
    createSource: (url) => new FakeSource(url) as unknown as EventSource,
    isVisible: () => visible,
    onVisible: (handler) => { visibilityHandlers.add(handler); return () => { visibilityHandlers.delete(handler) } }
  })
}

afterEach(() => { __setWorldStreamDepsForTesting(null); vi.restoreAllMocks() })

describe('shared World stream', () => {
  it('opens exactly one connection for several listeners, and closes it with the last', () => {
    install()
    const a = subscribeToWorldStream('7', () => {})
    const b = subscribeToWorldStream('7', () => {})
    expect(FakeSource.all).toHaveLength(1)
    expect(FakeSource.all[0]!.url).toBe('/api/worlds/7/maps/stream')
    expect(worldStreamListenerCount('7')).toBe(2)
    a()
    expect(FakeSource.all[0]!.closed).toBe(false)
    b()
    expect(FakeSource.all[0]!.closed).toBe(true)
    expect(worldStreamListenerCount('7')).toBe(0)
  })

  it('delivers broadcasts, activations and catch-up to every listener', () => {
    install()
    const first: MapVisibilityStreamEvent[] = []
    const second: MapVisibilityStreamEvent[] = []
    subscribeToWorldStream('7', (e) => first.push(e))
    subscribeToWorldStream('7', (e) => second.push(e))
    const source = FakeSource.all[0]!
    source.fire('open')
    source.fire('map-visibility', { scope: 'encounters' })
    source.fire('map-visibility', { scope: 'nonsense' })
    source.fire('map-activation', { id: 'a1', worldId: '7', mapKey: 'crater', mapId: '1', mapTitle: 'Crater', encounterId: null, ttlMs: 60000, ageMs: 5 })
    source.fire('map-activation', { nope: true })
    for (const seen of [first, second]) {
      expect(seen.map((e) => e.reason)).toEqual(['catch-up', 'broadcast', 'activation'])
    }
  })

  it('a listener joining an open connection is told to catch up once, without a new stream', async () => {
    install()
    subscribeToWorldStream('7', () => {})
    FakeSource.all[0]!.fire('open')
    const late: MapVisibilityStreamEvent[] = []
    subscribeToWorldStream('7', (e) => late.push(e))
    await Promise.resolve()
    expect(late).toEqual([{ reason: 'catch-up' }])
    expect(FakeSource.all).toHaveLength(1)
  })

  it('one failing listener never starves the others; access-lost closes the stream', () => {
    install()
    const good: MapVisibilityStreamEvent[] = []
    subscribeToWorldStream('7', () => { throw new Error('boom') })
    subscribeToWorldStream('7', (e) => good.push(e))
    const source = FakeSource.all[0]!
    source.fire('access-lost')
    expect(good).toEqual([{ reason: 'access-lost' }])
    expect(source.closed).toBe(true)
  })

  it('Worlds do not share a connection, and a visible tab catches up', () => {
    install()
    const seen: MapVisibilityStreamEvent[] = []
    subscribeToWorldStream('7', (e) => seen.push(e))
    subscribeToWorldStream('8', () => {})
    expect(FakeSource.all.map((s) => s.url)).toEqual(['/api/worlds/7/maps/stream', '/api/worlds/8/maps/stream'])
    visible = false; fireVisibility()
    visible = true; fireVisibility()
    expect(seen).toEqual([{ reason: 'catch-up' }])
  })
})
