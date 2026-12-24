import { describe, expect, it } from 'vitest'
import { __pendingLockCountForTesting, withCharacterLock } from '../../../server/utils/character-write-lock'
import { applyDamage, emptyCharacterHealth, type StoredCharacterHealth } from '../../../app/lib/characters/health'

// The exact shape of applyRecoveryAction's damage path: read the stored
// block, compute with the pure function, write the whole block back, with a
// real await between read and write (the Directus round trips).
function fakeStore(initial: StoredCharacterHealth) {
  let stored = initial
  return {
    read: async () => { await new Promise((r) => setTimeout(r, 5)); return stored },
    write: async (next: StoredCharacterHealth) => { await new Promise((r) => setTimeout(r, 5)); stored = next },
    get value() { return stored }
  }
}

describe('health read-modify-write (the reproducible lost update)', () => {
  const start = { ...emptyCharacterHealth(), currentHp: 30 }

  async function damage(store: ReturnType<typeof fakeStore>, amount: number) {
    const current = await store.read()
    await store.write(applyDamage(current, amount))
  }

  it('WITHOUT serialization two simultaneous hits lose one of them (this is the bug)', async () => {
    const store = fakeStore(start)
    await Promise.all([damage(store, 5), damage(store, 7)])
    expect(store.value.currentHp).not.toBe(30 - 12) // 18 expected; one hit vanished
    expect([25, 23]).toContain(store.value.currentHp)
  })

  it('WITH the per-character lock both hits land, whatever the interleaving', async () => {
    const store = fakeStore(start)
    await Promise.all([
      withCharacterLock('character-health:1', () => damage(store, 5)),
      withCharacterLock('character-health:1', () => damage(store, 7)),
      withCharacterLock('character-health:1', () => damage(store, 3))
    ])
    expect(store.value.currentHp).toBe(30 - 15)
  })

  it('serializes in arrival order and does not block different characters', async () => {
    const order: string[] = []
    const slow = withCharacterLock('a', async () => { await new Promise((r) => setTimeout(r, 20)); order.push('a1') })
    const queued = withCharacterLock('a', async () => { order.push('a2') })
    const other = withCharacterLock('b', async () => { order.push('b1') })
    await Promise.all([slow, queued, other])
    expect(order).toEqual(['b1', 'a1', 'a2'])
  })

  it('a throwing operation releases the key and does not wedge the queue', async () => {
    await expect(withCharacterLock('c', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(withCharacterLock('c', async () => 'next')).resolves.toBe('next')
    expect(__pendingLockCountForTesting()).toBe(0)
  })
})
