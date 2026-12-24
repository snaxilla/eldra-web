import { describe, expect, it, vi } from 'vitest'
import {
  createRefreshCoordinator,
  reconcileDraftField,
  valuesEqual,
  type Timers
} from '../../../app/lib/characters/live-sync'

// A manual clock so debounce/max-wait behaviour is exact, not timing-based.
function manualTimers() {
  let now = 0
  let nextId = 1
  const pending = new Map<number, { at: number; fn: () => void }>()
  const timers: Timers = {
    setTimeout: (fn, ms) => { const id = nextId++; pending.set(id, { at: now + ms, fn }); return id },
    clearTimeout: (h) => { pending.delete(h as number) },
    now: () => now
  }
  return {
    timers,
    advance(ms: number) {
      const target = now + ms
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        now = due[1].at
        pending.delete(due[0])
        due[1].fn()
      }
      now = target
    }
  }
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('refresh coordinator', () => {
  it('coalesces a burst of signals into one read', async () => {
    const clock = manualTimers()
    const fetchState = vi.fn(async () => 'state')
    const apply = vi.fn()
    const c = createRefreshCoordinator({ fetchState, apply, timers: clock.timers, debounceMs: 80, maxWaitMs: 400 })
    for (let i = 0; i < 20; i++) { c.requestRefresh(); clock.advance(10) }
    clock.advance(100)
    await flush()
    expect(fetchState).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('never starves: a continuous stream of signals still reads within maxWait', async () => {
    const clock = manualTimers()
    const fetchState = vi.fn(async () => 'state')
    const c = createRefreshCoordinator({ fetchState, apply: () => {}, timers: clock.timers, debounceMs: 80, maxWaitMs: 400 })
    for (let i = 0; i < 80; i++) { c.requestRefresh(); clock.advance(20); await flush() } // 1.6s of constant signals
    expect(fetchState.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('reads again when a signal arrives while a read is in flight (that response may already be stale)', async () => {
    const clock = manualTimers()
    const first = deferred<string>()
    const fetchState = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue('second')
    const applied: string[] = []
    const c = createRefreshCoordinator({ fetchState, apply: (s: string) => applied.push(s), timers: clock.timers })
    c.requestRefresh(); clock.advance(100); await flush()
    expect(fetchState).toHaveBeenCalledTimes(1)
    c.requestRefresh() // newer change while read #1 is outstanding
    first.resolve('first'); await flush()
    clock.advance(100); await flush()
    expect(fetchState).toHaveBeenCalledTimes(2)
    expect(applied).toEqual(['first', 'second']) // the older one is applied in order, then superseded; never the reverse
  })

  it('never applies a read that overlapped one of this view\'s own writes, and re-reads afterwards', async () => {
    const clock = manualTimers()
    const slow = deferred<string>()
    const fetchState = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue('after-write')
    const applied: string[] = []
    const c = createRefreshCoordinator({ fetchState, apply: (s: string) => applied.push(s), timers: clock.timers })
    c.requestRefresh(); clock.advance(100); await flush()      // read starts (pre-write snapshot)
    const end = c.beginLocalWrite()                            // user writes while it is outstanding
    slow.resolve('pre-write-snapshot'); await flush()
    expect(applied).toEqual([])                                // old value NOT put back on screen
    end(); clock.advance(100); await flush()
    expect(applied).toEqual(['after-write'])
  })

  it('does not start a read while a local write is pending, and runs it when the write ends', async () => {
    const clock = manualTimers()
    const fetchState = vi.fn(async () => 'x')
    const c = createRefreshCoordinator({ fetchState, apply: () => {}, timers: clock.timers })
    const end = c.beginLocalWrite()
    c.requestRefresh(); clock.advance(500); await flush()
    expect(fetchState).not.toHaveBeenCalled()
    end(); end() // idempotent
    clock.advance(100); await flush()
    expect(fetchState).toHaveBeenCalledTimes(1)
  })

  it('applies nothing after dispose, even for a read already in flight', async () => {
    const clock = manualTimers()
    const d = deferred<string>()
    const apply = vi.fn()
    const c = createRefreshCoordinator({ fetchState: () => d.promise, apply, timers: clock.timers })
    c.requestRefreshNow(); await flush()
    c.dispose()
    d.resolve('late'); await flush()
    expect(apply).not.toHaveBeenCalled()
    c.requestRefresh(); clock.advance(1000); await flush()
    expect(apply).not.toHaveBeenCalled()
    expect(c.state.disposed).toBe(true)
  })

  it('reports a failed read through onError and applies nothing', async () => {
    const clock = manualTimers()
    const onError = vi.fn()
    const apply = vi.fn()
    const c = createRefreshCoordinator({ fetchState: async () => { throw new Error('boom') }, apply, onError, timers: clock.timers })
    c.requestRefreshNow(); await flush()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('reconcileDraftField', () => {
  it('follows the server when the field is untouched', () => {
    expect(reconcileDraftField('10', '10', '7')).toEqual({ draft: '7', conflict: null })
  })
  it('keeps an unsaved edit and flags a conflict when the saved value moved', () => {
    expect(reconcileDraftField('typing', '10', '7')).toEqual({ draft: 'typing', conflict: { remote: '7' } })
  })
  it('does nothing when the saved value did not change', () => {
    expect(reconcileDraftField('typing', '10', '10')).toEqual({ draft: 'typing', conflict: null })
  })
  it('does not flag a conflict when the edit converged on the saved value', () => {
    expect(reconcileDraftField('7', '10', '7')).toEqual({ draft: '7', conflict: null })
  })
})

describe('valuesEqual', () => {
  it('compares plain saved-state structurally', () => {
    expect(valuesEqual({ a: [1, { b: 2 }], c: null }, { c: null, a: [1, { b: 2 }] })).toBe(true)
    expect(valuesEqual({ a: [1] }, { a: [1, 2] })).toBe(false)
    expect(valuesEqual([], {})).toBe(false)
    expect(valuesEqual(null, {})).toBe(false)
  })
})
