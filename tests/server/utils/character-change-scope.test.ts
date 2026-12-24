import { afterEach, describe, expect, it } from 'vitest'
import {
  __setCharacterChangePublisherForTesting,
  defineCharacterWriteHandler,
  markCharacterChanged,
  runWithCharacterChangeScope
} from '../../../server/utils/character-change-scope'

type Published = { characterId: string; domains: string[]; originId: string | null }
const published: Published[] = []
const settle = () => new Promise((r) => setTimeout(r, 5))

function record() {
  published.length = 0
  __setCharacterChangePublisherForTesting((c) => { published.push({ ...c, domains: [...c.domains].sort() }) })
}
afterEach(() => __setCharacterChangePublisherForTesting(null))

describe('character change scope', () => {
  it('publishes one event per character after the handler finishes, not after each write', async () => {
    record()
    await runWithCharacterChangeScope('origin-abcdef', async () => {
      markCharacterChanged('10', 'spellcasting')
      markCharacterChanged('10', 'resources')
      await settle()
      expect(published).toEqual([]) // a rest in progress is not announced half-done
      markCharacterChanged('10', 'health')
    })
    await settle()
    expect(published).toEqual([{ characterId: '10', domains: ['health', 'resources', 'spellcasting'], originId: 'origin-abcdef' }])
  })

  it('announces a character it changed that was not the route\'s own (combat target)', async () => {
    record()
    await runWithCharacterChangeScope(null, async () => { markCharacterChanged('20', 'health') })
    await settle()
    expect(published.map((p) => p.characterId)).toEqual(['20'])
  })

  it('still publishes when the handler throws after a committed write (a half-failed rest is still a change)', async () => {
    record()
    await expect(runWithCharacterChangeScope(null, async () => {
      markCharacterChanged('10', 'spellcasting')
      throw new Error('resource recovery failed')
    })).rejects.toThrow('resource recovery failed')
    await settle()
    expect(published).toHaveLength(1)
  })

  it('publishes nothing for a request that wrote nothing (validation failure, forbidden)', async () => {
    record()
    await expect(runWithCharacterChangeScope(null, async () => { throw new Error('403') })).rejects.toThrow()
    await settle()
    expect(published).toEqual([])
  })

  it('keeps concurrent requests apart (no cross-contamination of marks or origins)', async () => {
    record()
    await Promise.all([
      runWithCharacterChangeScope('aaaaaaaa', async () => { await settle(); markCharacterChanged('1', 'health') }),
      runWithCharacterChangeScope('bbbbbbbb', async () => { markCharacterChanged('2', 'notes') })
    ])
    await settle()
    expect(published.find((p) => p.characterId === '1')?.originId).toBe('aaaaaaaa')
    expect(published.find((p) => p.characterId === '2')?.originId).toBe('bbbbbbbb')
  })

  it('publishes immediately when there is no scope (scripts, future callers)', async () => {
    record()
    markCharacterChanged('7', 'inventory')
    await settle()
    expect(published).toEqual([{ characterId: '7', domains: ['inventory'], originId: null }])
  })

  it('discards a malformed origin instead of trusting it', async () => {
    record()
    await runWithCharacterChangeScope('<script>alert(1)</script>', async () => { markCharacterChanged('1', 'health') })
    await settle()
    expect(published[0].originId).toBeNull()
  })

  it('a publisher failure never fails the write', async () => {
    __setCharacterChangePublisherForTesting(() => { throw new Error('bridge down') })
    await expect(runWithCharacterChangeScope(null, async () => { markCharacterChanged('1', 'health'); return 'ok' })).resolves.toBe('ok')
    await settle()
  })
})

describe('defineCharacterWriteHandler', () => {
  it('reads the origin header from the request and announces what the handler wrote', async () => {
    record()
    const handler = defineCharacterWriteHandler(async () => { markCharacterChanged('5', 'notes'); return 'done' }) as unknown as (e: unknown) => Promise<string>
    const event = { node: { req: { headers: { 'x-eldra-sync-origin': 'viewABCDEFGH' } } } }
    await expect(handler(event)).resolves.toBe('done')
    await settle()
    expect(published).toEqual([{ characterId: '5', domains: ['notes'], originId: 'viewABCDEFGH' }])
  })

  it('works for a hand-built event with no node request (route unit tests do this)', async () => {
    record()
    const handler = defineCharacterWriteHandler(async () => 'ok') as unknown as (e: unknown) => Promise<string>
    await expect(handler({ context: {} })).resolves.toBe('ok')
  })
})
