import { describe, expect, it } from 'vitest'
import { createSharedStreamRegistry, type SharedStreamSource } from '../../../app/lib/rolls/shared-stream'

function fakeSource() {
  const listeners = new Set<(event: MessageEvent) => void>()
  const source: SharedStreamSource & { closed: boolean, emit: (data: string) => void, listenerCount: () => number } = {
    closed: false,
    addEventListener: (_type, listener) => { listeners.add(listener) },
    removeEventListener: (_type, listener) => { listeners.delete(listener) },
    close() { source.closed = true },
    emit: data => listeners.forEach(listener => listener({ data } as MessageEvent)),
    listenerCount: () => listeners.size
  }
  return source
}

describe('shared roll stream registry', () => {
  it('opens one connection per world however many views subscribe', () => {
    const opened: string[] = []
    const source = fakeSource()
    const registry = createSharedStreamRegistry((worldId) => { opened.push(worldId); return source })
    const seen: string[] = []
    registry.subscribe('1', 'roll', e => seen.push(`map:${e.data}`))
    registry.subscribe('1', 'roll', e => seen.push(`sheet:${e.data}`))
    expect(opened).toEqual(['1'])
    source.emit('x')
    expect(seen).toEqual(['map:x', 'sheet:x'])
  })

  it('keeps the connection until the last subscriber leaves, and closing twice is harmless', () => {
    const source = fakeSource()
    const registry = createSharedStreamRegistry(() => source)
    const a = registry.subscribe('1', 'roll', () => {})
    const b = registry.subscribe('1', 'roll', () => {})
    a(); a()
    expect(source.closed).toBe(false)
    expect(source.listenerCount()).toBe(1)
    b()
    expect(source.closed).toBe(true)
    expect(registry.openCount()).toBe(0)
  })

  it('opens a fresh connection after everyone left, and one per world', () => {
    const sources: ReturnType<typeof fakeSource>[] = []
    const registry = createSharedStreamRegistry(() => { const s = fakeSource(); sources.push(s); return s })
    registry.subscribe('1', 'roll', () => {})()
    registry.subscribe('1', 'roll', () => {})
    registry.subscribe('2', 'roll', () => {})
    expect(sources).toHaveLength(3)
    expect(registry.openCount()).toBe(2)
  })
})
