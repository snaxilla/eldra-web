import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  __resetCharacterSyncBridgeForTesting,
  __setCharacterSyncDepsForTesting,
  characterSyncBridgeStatus,
  closeCharacterSyncStreamsForSession,
  SESSION_RECHECK_MS,
  publishCharacterChange,
  registerCharacterSyncClient,
  setWatchedCharacters,
  sweepCharacterSyncClient
} from '../../../server/utils/character-sync-bridge'
import type { Principal } from '../../../server/utils/authorization'

// A tiny world: two characters (10 world-visible, 11 private to account "owner"),
// three accounts (gm, owner, other) in world 1; "outsider" is not a member.
type Role = 'gm' | 'player' | null
const roles = new Map<string, Role>()
const characters = new Map<string, { visibility: string; ownerAccountId: string | null }>()
let now = 1_000_000

function principalFor(accountId: string): Principal | null {
  if (accountId === 'deleted') return null
  const role = roles.get(accountId) ?? null
  const caps = new Set<string>()
  if (role) caps.add('world.read')
  if (role === 'gm') caps.add('world.character.edit_any')
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(role ? [['1', caps as never]] : [])
  } as unknown as Principal
}

beforeEach(() => {
  __resetCharacterSyncBridgeForTesting()
  roles.clear(); characters.clear()
  roles.set('gm', 'gm'); roles.set('owner', 'player'); roles.set('other', 'player')
  characters.set('10', { visibility: 'world', ownerAccountId: 'owner' })
  characters.set('11', { visibility: 'private', ownerAccountId: 'owner' })
  now = 1_000_000
  __setCharacterSyncDepsForTesting({
    resolvePrincipal: async (id) => principalFor(id),
    loadVisibility: async (worldId, characterId) => {
      const c = characters.get(characterId)
      return c ? { worldId, visibility: c.visibility, ownerAccountId: c.ownerAccountId, entityType: 'pc' } : null
    },
    now: () => now
  })
})
afterEach(() => __setCharacterSyncDepsForTesting(null))

function connect(accountId: string, worldId = '1') {
  const events: Array<{ name: string; payload: Record<string, unknown> }> = []
  let closed = false
  const reg = registerCharacterSyncClient({
    worldId, accountId,
    send: (name, payload) => { events.push({ name, payload: payload as Record<string, unknown> }) },
    close: () => { closed = true }
  })
  return { ...reg, accountId, events, isClosed: () => closed }
}

const change = (characterId: string, originId: string | null = null) =>
  publishCharacterChange({ characterId, domains: ['health'], originId })
const characterEvents = (c: { events: Array<{ name: string }> }) => c.events.filter((e) => e.name === 'character')
// The 1s principal/visibility memo is keyed on the injected clock.
const tick = (ms = 1500) => { now += ms }

describe('character sync bridge -- authorization', () => {
  it('delivers only to streams that watched the character, and carries no sheet data', async () => {
    const gm = connect('gm'); const owner = connect('owner'); const bystander = connect('other')
    await setWatchedCharacters({ streamId: gm.streamId, accountId: 'gm', worldId: '1', characterIds: ['10', '11'] })
    await setWatchedCharacters({ streamId: owner.streamId, accountId: 'owner', worldId: '1', characterIds: ['10', '11'] })
    // `other` watches nothing.
    await change('10', 'origin-1')
    expect(characterEvents(gm)).toHaveLength(1)
    expect(characterEvents(owner)).toHaveLength(1)
    expect(characterEvents(bystander)).toHaveLength(0)
    const payload = characterEvents(gm)[0].payload
    expect(Object.keys(payload).sort()).toEqual(['bootId', 'characterId', 'domains', 'emittedAt', 'originId', 'rev', 'type'])
    expect(payload.originId).toBe('origin-1')
  })

  it('refuses to watch a private character the caller may not read, indistinguishable from a missing one', async () => {
    const other = connect('other')
    const result = await setWatchedCharacters({ streamId: other.streamId, accountId: 'other', worldId: '1', characterIds: ['11', '999'] })
    expect(result).toMatchObject({ ok: true, accepted: [] })
    await change('11')
    expect(other.events).toEqual([])
  })

  it('rejects a stream id presented by a different account or world (a leaked id steers nothing)', async () => {
    const owner = connect('owner')
    expect(await setWatchedCharacters({ streamId: owner.streamId, accountId: 'other', worldId: '1', characterIds: ['10'] }))
      .toEqual({ ok: false, reason: 'unknown-stream' })
    expect(await setWatchedCharacters({ streamId: owner.streamId, accountId: 'owner', worldId: '2', characterIds: ['10'] }))
      .toEqual({ ok: false, reason: 'unknown-stream' })
    expect(await setWatchedCharacters({ streamId: 'nope', accountId: 'owner', worldId: '1', characterIds: ['10'] }))
      .toEqual({ ok: false, reason: 'unknown-stream' })
  })

  it('a non-member of the world can never watch anything', async () => {
    const outsider = connect('outsider')
    const result = await setWatchedCharacters({ streamId: outsider.streamId, accountId: 'outsider', worldId: '1', characterIds: ['10'] })
    expect(result).toMatchObject({ ok: true, accepted: [] })
  })

  it('does not leak across worlds: a stream bound to world 2 never receives world 1 characters', async () => {
    const w2 = connect('gm', '2')
    const result = await setWatchedCharacters({ streamId: w2.streamId, accountId: 'gm', worldId: '2', characterIds: ['10'] })
    expect(result).toMatchObject({ accepted: [] }) // gm has no role in world 2
  })

  it('caps how many characters one stream may watch', async () => {
    const gm = connect('gm')
    const ids = Array.from({ length: 201 }, (_, i) => String(i))
    expect(await setWatchedCharacters({ streamId: gm.streamId, accountId: 'gm', worldId: '1', characterIds: ids }))
      .toEqual({ ok: false, reason: 'too-many' })
  })
})

describe('character sync bridge -- revalidation on every delivery', () => {
  it('tells a watcher it lost access when ownership moves, and stops sending that character', async () => {
    const owner = connect('owner'); const gm = connect('gm')
    await setWatchedCharacters({ streamId: owner.streamId, accountId: 'owner', worldId: '1', characterIds: ['11'] })
    await setWatchedCharacters({ streamId: gm.streamId, accountId: 'gm', worldId: '1', characterIds: ['11'] })
    await change('11')
    expect(characterEvents(owner)).toHaveLength(1)

    characters.get('11')!.ownerAccountId = 'other' // GM reassigns the private character
    tick()
    await change('11')
    expect(owner.events.at(-1)).toMatchObject({ name: 'access-lost', payload: { characterId: '11' } })
    expect(characterEvents(owner)).toHaveLength(1) // no further change events

    tick()
    await change('11')
    expect(owner.events.filter((e) => e.name === 'access-lost')).toHaveLength(1) // told once, then dropped
    expect(characterEvents(gm).length).toBe(3) // the GM keeps receiving
  })

  it('revalidates IMMEDIATELY after an access change, not from a memo taken a moment earlier', async () => {
    const owner = connect('owner')
    await setWatchedCharacters({ streamId: owner.streamId, accountId: 'owner', worldId: '1', characterIds: ['11'] })
    // No clock tick: the watch call above just primed the 1s memo.
    characters.get('11')!.ownerAccountId = 'other'
    await publishCharacterChange({ characterId: '11', domains: ['access'], originId: null })
    expect(owner.events.map((e) => e.name)).toEqual(['access-lost'])
    expect(characterEvents(owner)).toHaveLength(0) // not even one more change event leaks out
  })

  it('loses access when a membership is removed even if no character event fires (sweep)', async () => {
    const owner = connect('owner')
    await setWatchedCharacters({ streamId: owner.streamId, accountId: 'owner', worldId: '1', characterIds: ['10'] })
    roles.delete('owner')
    tick()
    expect(await sweepCharacterSyncClient(owner.streamId)).toBe(true)
    expect(owner.events.at(-1)).toMatchObject({ name: 'access-lost', payload: { characterId: '10' } })
  })

  it('a deleted character is reported as access lost to its watchers', async () => {
    const gm = connect('gm')
    await setWatchedCharacters({ streamId: gm.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    characters.delete('10')
    tick()
    await change('10')
    expect(gm.events.at(-1)?.name).toBe('access-lost')
  })

  it('closes the stream when the account itself no longer resolves', async () => {
    const gone = connect('deleted')
    expect(await sweepCharacterSyncClient(gone.streamId)).toBe(false)
    expect(gone.events.at(-1)).toMatchObject({ name: 'access-lost', payload: { scope: 'account' } })
    expect(gone.isClosed()).toBe(true)
  })

  it('closes a stream older than the maximum age so the browser must re-authenticate', async () => {
    const gm = connect('gm')
    const real = Date.now
    Date.now = () => real() + 11 * 60 * 1000
    try {
      expect(await sweepCharacterSyncClient(gm.streamId)).toBe(false)
    } finally { Date.now = real }
    expect(gm.events.at(-1)?.name).toBe('reconnect')
    expect(gm.isClosed()).toBe(true)
  })

  it('survives a client whose send throws without starving the others', async () => {
    const bad = registerCharacterSyncClient({ worldId: '1', accountId: 'gm', send: () => { throw new Error('socket') }, close: () => {} })
    const good = connect('gm')
    await setWatchedCharacters({ streamId: bad.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    await setWatchedCharacters({ streamId: good.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    await expect(change('10')).resolves.toBeUndefined()
    expect(characterEvents(good)).toHaveLength(1)
  })
})

describe('character sync bridge -- lifecycle and ordering', () => {
  it('unregister removes the client, and revs are strictly increasing', async () => {
    const gm = connect('gm')
    await setWatchedCharacters({ streamId: gm.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    await change('10'); await change('10'); await change('10')
    const revs = characterEvents(gm).map((e) => e.payload.rev)
    expect(revs).toEqual([...revs].sort((a, b) => a - b))
    expect(new Set(revs).size).toBe(3)
    gm.unregister()
    expect(characterSyncBridgeStatus().clients).toBe(0)
    await change('10')
    expect(characterEvents(gm)).toHaveLength(3)
  })

  it('reports how recently a character changed so a late-connecting view can tell it missed one', async () => {
    const gm = connect('gm')
    await change('10') // nobody watching; still recorded
    const result = await setWatchedCharacters({ streamId: gm.streamId, accountId: 'gm', worldId: '1', characterIds: ['10', '11'] })
    expect(result.ok && result.changedAgoMs['10']).toBeGreaterThanOrEqual(0)
    expect(result.ok && result.changedAgoMs['11']).toBeNull()
  })
})

describe('session validation on the stream', () => {
  function withSession(accountId: string, verdicts: Array<'valid' | 'revoked' | 'refresh'>, keys = ['k1']) {
    const events: Array<{ name: string; payload: Record<string, unknown> }> = []
    let closed = false
    let checks = 0
    const reg = registerCharacterSyncClient({
      worldId: '1', accountId,
      send: (name, payload) => { events.push({ name, payload: payload as Record<string, unknown> }) },
      close: () => { closed = true },
      session: { keys, validate: async () => { checks += 1; return verdicts[Math.min(checks - 1, verdicts.length - 1)]! } }
    })
    return { ...reg, events, isClosed: () => closed, checks: () => checks }
  }

  it('a sweep ends a revoked session: access-lost (session scope), stream closed, nothing delivered after', async () => {
    const c = withSession('gm', ['valid', 'revoked'])
    await setWatchedCharacters({ streamId: c.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    expect(await sweepCharacterSyncClient(c.streamId)).toBe(true)
    expect(await sweepCharacterSyncClient(c.streamId)).toBe(false)
    expect(c.events.at(-1)).toMatchObject({ name: 'access-lost', payload: { scope: 'session', reason: 'revoked' } })
    expect(c.isClosed()).toBe(true)
    c.events.length = 0
    await publishCharacterChange({ characterId: '10', domains: ['health'], originId: null })
    expect(c.events).toEqual([])
  })

  it('an event is not delivered on a session that was revoked since the last check (no indefinite use of a cached principal)', async () => {
    const realNow = Date.now
    let t = realNow()
    Date.now = () => t
    try {
      const c = withSession('gm', ['revoked'])
      await setWatchedCharacters({ streamId: c.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
      // Within the recheck window the last verdict stands (bounded staleness)...
      await publishCharacterChange({ characterId: '10', domains: ['health'], originId: null })
      expect(c.events.filter((e) => e.name === 'character')).toHaveLength(1)
      // ...once it is older than SESSION_RECHECK_MS the delivery revalidates.
      t += SESSION_RECHECK_MS + 1
      await publishCharacterChange({ characterId: '10', domains: ['health'], originId: null })
      expect(c.events.filter((e) => e.name === 'character')).toHaveLength(1)
      expect(c.events.at(-1)).toMatchObject({ name: 'access-lost', payload: { scope: 'session' } })
      expect(c.isClosed()).toBe(true)
    } finally { Date.now = realNow }
  })

  it('a credential that needs renewing makes the browser reconnect rather than be told access is lost', async () => {
    const c = withSession('gm', ['refresh'])
    await setWatchedCharacters({ streamId: c.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    expect(await sweepCharacterSyncClient(c.streamId)).toBe(false)
    expect(c.events.at(-1)).toMatchObject({ name: 'reconnect', payload: { reason: 'session-refresh' } })
  })

  it('concurrent checks share one validation', async () => {
    const c = withSession('gm', ['valid'])
    await setWatchedCharacters({ streamId: c.streamId, accountId: 'gm', worldId: '1', characterIds: ['10'] })
    await Promise.all([sweepCharacterSyncClient(c.streamId), sweepCharacterSyncClient(c.streamId)])
    expect(c.checks()).toBe(1)
  })

  it('logout ends exactly the streams that authenticated with the presented credential', async () => {
    const mine = withSession('gm', ['valid'], ['mine'])
    const theirs = withSession('gm', ['valid'], ['theirs'])
    expect(closeCharacterSyncStreamsForSession(['mine'])).toBe(1)
    expect(mine.isClosed()).toBe(true)
    expect(mine.events.at(-1)).toMatchObject({ name: 'access-lost', payload: { scope: 'session', reason: 'logout' } })
    expect(theirs.isClosed()).toBe(false)
    expect(closeCharacterSyncStreamsForSession([])).toBe(0)
  })
})
