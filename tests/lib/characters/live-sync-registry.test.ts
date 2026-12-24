import { describe, expect, it, vi } from 'vitest'
import {
  createLiveSyncRegistry,
  type LiveSyncEventSource,
  type LiveSyncHandlers
} from '../../../app/lib/characters/live-sync-registry'

type Listener = (event: { data: string }) => void

function fakeSource() {
  const listeners = new Map<string, Set<Listener>>()
  const source: LiveSyncEventSource & {
    closed: boolean; readyState: number
    emit: (type: string, payload?: unknown) => void; listenerCount: () => number
  } = {
    closed: false,
    readyState: 1,
    addEventListener: (type, l) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(l) },
    removeEventListener: (type, l) => { listeners.get(type)?.delete(l) },
    close() { source.closed = true },
    emit: (type, payload = {}) => listeners.get(type)?.forEach((l) => l({ data: JSON.stringify(payload) })),
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0)
  }
  return source
}

function manualTimers() {
  let nextId = 1
  const pending = new Map<number, { at: number; fn: () => void }>()
  let now = 0
  return {
    setTimeout: (fn: () => void, ms: number) => { const id = nextId++; pending.set(id, { at: now + ms, fn }); return id },
    clearTimeout: (h: unknown) => { pending.delete(h as number) },
    advance(ms: number) {
      const target = now + ms
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        now = due[1].at; pending.delete(due[0]); due[1].fn()
      }
      now = target
    },
    pendingCount: () => pending.size
  }
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

function harness() {
  const sources: ReturnType<typeof fakeSource>[] = []
  const watches: Array<{ worldId: string; streamId: string; ids: string[] }> = []
  const t = manualTimers()
  const windowListeners = new Map<string, () => void>()
  const registry = createLiveSyncRegistry({
    openSource: () => { const s = fakeSource(); sources.push(s); return s },
    postWatch: async (worldId, streamId, ids) => {
      watches.push({ worldId, streamId, ids })
      return { accepted: ids, changedAgoMs: Object.fromEntries(ids.map((i) => [i, null])) }
    },
    setTimeout: t.setTimeout, clearTimeout: t.clearTimeout,
    addWindowListener: (type, fn) => { windowListeners.set(type, fn); return () => windowListeners.delete(type) },
    isVisible: () => true,
    watchdogMs: 70_000
  })
  return { registry, sources, watches, t, windowListeners }
}

function handlers(over: Partial<LiveSyncHandlers> = {}): LiveSyncHandlers & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    onChange: (e) => calls.push(`change:${e.characterId}:${e.originId}`),
    onResync: (r) => calls.push(`resync:${r}`),
    onConnected: () => calls.push('connected'),
    onAccessLost: () => calls.push('lost'),
    ...over
  } as LiveSyncHandlers & { calls: string[] }
}

describe('live sync registry', () => {
  it('opens exactly one connection per world however many views subscribe, and watches the union', async () => {
    const h = harness()
    const a = handlers(); const b = handlers(); const c = handlers()
    h.registry.subscribe('1', '10', a)
    h.registry.subscribe('1', '10', b) // floating window, same character
    h.registry.subscribe('1', '11', c)
    expect(h.sources).toHaveLength(1)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'boot' })
    await flush()
    expect(h.watches.at(-1)).toEqual({ worldId: '1', streamId: 's1', ids: ['10', '11'] })
  })

  it('routes an event to every view of that character only', async () => {
    const h = harness()
    const a = handlers(); const b = handlers(); const other = handlers()
    h.registry.subscribe('1', '10', a); h.registry.subscribe('1', '10', b); h.registry.subscribe('1', '11', other)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'x' }); await flush()
    h.sources[0].emit('character', { characterId: '10', domains: ['health'], rev: 1, originId: 'abc' })
    expect(a.calls).toContain('change:10:abc')
    expect(b.calls).toContain('change:10:abc')
    expect(other.calls.some((c) => c.startsWith('change'))).toBe(false)
  })

  it('resyncs every view after a reconnect (missed events are unrecoverable otherwise), and says server-restart when the boot id changed', async () => {
    const h = harness()
    const a = handlers()
    h.registry.subscribe('1', '10', a)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'boot1' }); await flush()
    expect(a.calls).toEqual(['connected'])
    h.sources[0].emit('ready', { streamId: 's2', bootId: 'boot1' }); await flush()
    expect(a.calls.at(-1)).toBe('resync:reconnect')
    h.sources[0].emit('ready', { streamId: 's3', bootId: 'boot2' }); await flush()
    expect(a.calls.at(-1)).toBe('resync:server-restart')
    // The new stream id was re-watched before the resync was announced.
    expect(h.watches.at(-1)?.streamId).toBe('s3')
  })

  it('resyncs on tab becoming visible and on coming back online', async () => {
    const h = harness()
    const a = handlers()
    h.registry.subscribe('1', '10', a)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'b' }); await flush()
    h.windowListeners.get('visibilitychange')!()
    h.windowListeners.get('online')!()
    expect(a.calls).toEqual(['connected', 'resync:visible', 'resync:online'])
  })

  it('reopens a silent connection (half-open socket) and recovers without any focus event', async () => {
    const h = harness()
    const a = handlers()
    h.registry.subscribe('1', '10', a)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'b' }); await flush()
    h.t.advance(30_000); h.sources[0].emit('heartbeat') // proof of life resets the watchdog
    h.t.advance(60_000)
    expect(h.sources).toHaveLength(1)
    h.t.advance(15_000) // 75s of silence since the last heartbeat
    expect(h.sources[0].closed).toBe(true)
    h.t.advance(1)
    expect(h.sources).toHaveLength(2)
    h.sources[1].emit('ready', { streamId: 's2', bootId: 'b' }); await flush()
    expect(a.calls.at(-1)).toBe('resync:reconnect')
  })

  it('reopens an EventSource the browser gave up on (CLOSED), with backoff', async () => {
    const h = harness()
    h.registry.subscribe('1', '10', handlers())
    h.sources[0].readyState = 2
    h.sources[0].emit('error')
    expect(h.sources[0].closed).toBe(true)
    h.t.advance(1000)
    expect(h.sources).toHaveLength(2)
    h.sources[1].readyState = 2
    h.sources[1].emit('error')
    h.t.advance(1999); expect(h.sources).toHaveLength(2)
    h.t.advance(1); expect(h.sources).toHaveLength(3)
  })

  it('reopens when the server announces the stream reached its maximum age', async () => {
    const h = harness()
    h.registry.subscribe('1', '10', handlers())
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'b' }); await flush()
    h.sources[0].emit('reconnect', { reason: 'max-age' })
    expect(h.sources[0].closed).toBe(true)
    h.t.advance(0)
    expect(h.sources).toHaveLength(2)
  })

  it('delivers access-lost only to views of that character', async () => {
    const h = harness()
    const a = handlers(); const b = handlers()
    h.registry.subscribe('1', '10', a); h.registry.subscribe('1', '11', b)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'b' }); await flush()
    h.sources[0].emit('access-lost', { characterId: '10' })
    expect(a.calls).toContain('lost')
    expect(b.calls).not.toContain('lost')
  })

  it('releases everything: the last unsubscribe closes the connection, listeners and timers', async () => {
    const h = harness()
    const off1 = h.registry.subscribe('1', '10', handlers())
    const off2 = h.registry.subscribe('1', '11', handlers())
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'b' }); await flush()
    off1(); off1() // idempotent
    expect(h.sources[0].closed).toBe(false)
    await flush()
    expect(h.watches.at(-1)?.ids).toEqual(['11']) // the departed character is no longer watched
    off2()
    expect(h.sources[0].closed).toBe(true)
    expect(h.sources[0].listenerCount()).toBe(0)
    expect(h.t.pendingCount()).toBe(0)
    expect(h.registry.openCount()).toBe(0)
    expect(h.windowListeners.size).toBe(0)
  })

  it('closeAll (logout / account switch) drops every world at once', async () => {
    const h = harness()
    h.registry.subscribe('1', '10', handlers()); h.registry.subscribe('2', '20', handlers())
    expect(h.sources).toHaveLength(2)
    h.registry.closeAll()
    expect(h.sources.every((s) => s.closed)).toBe(true)
    expect(h.registry.openCount()).toBe(0)
    expect(h.t.pendingCount()).toBe(0)
  })

  it('ignores malformed events instead of throwing', async () => {
    const h = harness()
    const a = handlers()
    h.registry.subscribe('1', '10', a)
    const spy = vi.fn()
    expect(() => h.sources[0].emit('character', undefined)).not.toThrow(spy)
    expect(a.calls).toEqual([])
  })
})

describe('live sync registry: session ended', () => {
  it('a session-scope access-lost clears every view, closes the source and never reconnects', async () => {
    const h = harness()
    const a = handlers(); const b = handlers()
    h.registry.subscribe('1', '10', a)
    h.registry.subscribe('1', '11', b)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'boot' })
    await flush()
    h.sources[0].emit('access-lost', { scope: 'session', reason: 'revoked' })
    expect(a.calls).toContain('lost')
    expect(b.calls).toContain('lost')
    expect(h.sources[0].closed).toBe(true)
    h.t.advance(120_000)
    expect(h.sources).toHaveLength(1)
    // Becoming visible again does not resurrect a stream the server ended.
    h.windowListeners.get('visibilitychange')?.()
    expect(h.sources).toHaveLength(1)
  })

  it('a per-character access-lost leaves the stream and other characters alone', async () => {
    const h = harness()
    const a = handlers(); const b = handlers()
    h.registry.subscribe('1', '10', a)
    h.registry.subscribe('1', '11', b)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'boot' })
    await flush()
    h.sources[0].emit('access-lost', { characterId: '10' })
    expect(a.calls).toContain('lost')
    expect(b.calls).not.toContain('lost')
    expect(h.sources[0].closed).toBe(false)
  })

  it('stops retrying after repeated refusals and asks each view to read authoritatively once', async () => {
    const h = harness()
    const a = handlers()
    h.registry.subscribe('1', '10', a)
    for (let i = 0; i < 6; i++) {
      const src = h.sources.at(-1)!
      src.readyState = 2
      src.emit('error')
      h.t.advance(40_000)
    }
    const opened = h.sources.length
    expect(opened).toBeLessThanOrEqual(4)
    expect(a.calls.filter((c) => c === 'resync:reconnect')).toHaveLength(1)
    h.t.advance(300_000)
    expect(h.sources.length).toBe(opened)
  })

  it('a reconnect event (credential renewal) reopens through normal authentication', async () => {
    const h = harness()
    const a = handlers()
    h.registry.subscribe('1', '10', a)
    h.sources[0].emit('ready', { streamId: 's1', bootId: 'boot' })
    await flush()
    h.sources[0].emit('reconnect', { reason: 'session-refresh' })
    h.t.advance(1)
    expect(h.sources).toHaveLength(2)
    expect(h.sources[0].closed).toBe(true)
  })
})

describe('live sync registry: hidden tabs', () => {

  it('releases the connection after the grace period in the background and restores it, resynced, on return', async () => {
    const sources: ReturnType<typeof fakeSource>[] = []
    const t = manualTimers()
    const listeners = new Map<string, () => void>()
    let visible = true
    const registry = createLiveSyncRegistry({
      openSource: () => { const s = fakeSource(); sources.push(s); return s },
      postWatch: async (_w, _s, ids) => ({ accepted: ids }),
      setTimeout: t.setTimeout, clearTimeout: t.clearTimeout,
      addWindowListener: (type, fn) => { listeners.set(type, fn); return () => listeners.delete(type) },
      isVisible: () => visible,
      hiddenGraceMs: 20_000
    })
    const a = handlers()
    registry.subscribe('1', '10', a)
    sources[0].emit('ready', { streamId: 's1', bootId: 'b' })
    await flush()

    // Quick tab switch: nothing released.
    visible = false; listeners.get('visibilitychange')!()
    t.advance(5_000)
    visible = true; listeners.get('visibilitychange')!()
    t.advance(50_000)
    sources[0].emit('heartbeat')
    expect(sources[0].closed).toBe(false)

    // Stays hidden: released after the grace period; no reconnect loop.
    visible = false; listeners.get('visibilitychange')!()
    t.advance(20_001)
    expect(sources[0].closed).toBe(true)
    t.advance(300_000)
    expect(sources).toHaveLength(1)

    // Back: reconnects and every view resyncs.
    visible = true; listeners.get('visibilitychange')!()
    expect(sources).toHaveLength(2)
    expect(a.calls).toContain('resync:visible')
    sources[1].emit('ready', { streamId: 's2', bootId: 'b' })
    await flush()
    expect(a.calls.filter((c) => c.startsWith('resync:'))).not.toHaveLength(0)
  })
})

describe('one stream per browser profile (leadership)', () => {
  // A fake of navigator.locks semantics: exclusive, FIFO, shared by all "tabs".
  function lockManager() {
    const holders = new Map<string, symbol | null>()
    const queues = new Map<string, Array<{ id: symbol; granted: () => void }>>()
    const grantNext = (name: string) => {
      const next = queues.get(name)?.shift()
      if (!next) { holders.set(name, null); return }
      holders.set(name, next.id)
      next.granted()
    }
    return {
      acquire(name: string, onGranted: () => void) {
        const id = Symbol('tab')
        const q = queues.get(name) ?? queues.set(name, []).get(name)!
        q.push({ id, granted: onGranted })
        if (!holders.get(name)) grantNext(name)
        return () => {
          if (holders.get(name) === id) grantNext(name)
          else queues.set(name, (queues.get(name) ?? []).filter((e) => e.id !== id))
        }
      },
      holder: (name: string) => holders.get(name) ?? null
    }
  }

  function tab(locks: ReturnType<typeof lockManager>, visibleRef = { v: true }) {
    const sources: ReturnType<typeof fakeSource>[] = []
    const t = manualTimers()
    const windowListeners = new Map<string, () => void>()
    const registry = createLiveSyncRegistry({
      openSource: () => { const s = fakeSource(); sources.push(s); return s },
      postWatch: async (_w, _s, ids) => ({ accepted: ids, changedAgoMs: Object.fromEntries(ids.map((i) => [i, null])) }),
      setTimeout: t.setTimeout, clearTimeout: t.clearTimeout,
      addWindowListener: (type, fn) => { windowListeners.set(type, fn); return () => windowListeners.delete(type) },
      isVisible: () => visibleRef.v,
      acquireLeadership: (w, granted) => locks.acquire(`char:${w}`, granted),
      pollMs: 5_000
    })
    return { registry, sources, t, windowListeners, visibleRef }
  }

  it('only the leader tab opens a stream; the other holds none and polls', async () => {
    const locks = lockManager()
    const a = tab(locks); const b = tab(locks)
    const ha = handlers(); const hb = handlers()
    a.registry.subscribe('1', '10', ha)
    b.registry.subscribe('1', '10', hb)
    expect(a.sources).toHaveLength(1)
    expect(b.sources).toHaveLength(0)
    b.t.advance(5_000)
    expect(hb.calls).toEqual(['resync:reconnect'])
    b.t.advance(10_000)
    expect(hb.calls).toHaveLength(3)
    expect(ha.calls).toEqual([])
  })

  it('a hidden follower does not poll', () => {
    const locks = lockManager()
    const a = tab(locks); const b = tab(locks, { v: false })
    a.registry.subscribe('1', '10', handlers())
    const hb = handlers()
    b.registry.subscribe('1', '10', hb)
    b.t.advance(30_000)
    expect(hb.calls).toEqual([])
  })

  it('leadership passes to the waiting tab when the leader closes, which then streams and stops polling', async () => {
    const locks = lockManager()
    const a = tab(locks); const b = tab(locks)
    const off = a.registry.subscribe('1', '10', handlers())
    const hb = handlers()
    b.registry.subscribe('1', '10', hb)
    expect(b.sources).toHaveLength(0)
    off() // leader navigates away
    expect(a.sources[0].closed).toBe(true)
    expect(b.sources).toHaveLength(1)
    b.sources[0].emit('ready', { streamId: 's', bootId: 'x' }); await flush()
    expect(hb.calls).toContain('connected')
    const before = hb.calls.length
    b.t.advance(30_000)
    expect(hb.calls).toHaveLength(before)
  })

  it('a leader hidden past the grace period hands the stream to a visible tab, and re-queues when shown', async () => {
    const locks = lockManager()
    const a = tab(locks); const b = tab(locks)
    a.registry.subscribe('1', '10', handlers())
    b.registry.subscribe('1', '10', handlers())
    a.sources[0].emit('ready', { streamId: 's', bootId: 'x' }); await flush()
    a.visibleRef.v = false; a.windowListeners.get('visibilitychange')!()
    a.t.advance(20_001)
    expect(a.sources[0].closed).toBe(true)
    expect(b.sources).toHaveLength(1)
    // A comes back: it must NOT steal the stream (that would leave both open or flap).
    a.visibleRef.v = true; a.windowListeners.get('visibilitychange')!()
    expect(a.sources).toHaveLength(1)
    expect(b.sources[0].closed).toBe(false)
  })

  it('never holds more than one stream across any number of tabs, and none after all close', () => {
    const locks = lockManager()
    const tabs = [tab(locks), tab(locks), tab(locks)]
    const offs = tabs.map((x) => x.registry.subscribe('1', '10', handlers()))
    const open = () => tabs.reduce((n, x) => n + x.sources.filter((s) => !s.closed).length, 0)
    expect(open()).toBe(1)
    offs.forEach((o) => o())
    expect(open()).toBe(0)
    expect(locks.holder('char:1')).toBeNull()
  })

  it('without a lock manager every tab streams (documented fallback)', () => {
    const t = manualTimers()
    const sources: ReturnType<typeof fakeSource>[] = []
    const r = createLiveSyncRegistry({
      openSource: () => { const s = fakeSource(); sources.push(s); return s },
      postWatch: async () => ({ accepted: [] }), setTimeout: t.setTimeout, clearTimeout: t.clearTimeout
    })
    r.subscribe('1', '10', handlers())
    expect(sources).toHaveLength(1)
  })
})
