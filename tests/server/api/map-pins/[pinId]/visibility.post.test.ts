// POST /api/map-pins/:pinId/visibility -- GM pin audience control.
// Mirrors tests/server/api/map-pins/[pinId]/index.patch.test.ts's own
// routing shape (pin -> map -> World, via sequential
// directusServiceRequest calls), but exercises the REAL
// `requireMapVisibilityWriteAccess` (not mocked) so the Owner/GM-only
// write-authority boundary -- deliberately narrower than
// index.patch.test.ts's own `world.map.edit` gate, see this route's own
// header -- is genuinely proven, not just assumed.
// `setPinAudience`/`broadcastMapVisibilityChanged`/`listMembersForWorld`
// are mocked so this file stays about routing/authorization/validation,
// matching index.patch.test.ts's own convention of mocking `updatePin`.
//
// Selective pin reveals pass -- generalizes the old `{visibility:
// 'world'|'private'}` body into `{audience: {mode, accountIds?}}`; adds
// coverage for every new mode plus the specific-players membership
// validation this route now performs via `listMembersForWorld`.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { setPinAudienceMock } = vi.hoisted(() => ({
  setPinAudienceMock: vi.fn()
}))

vi.mock('../../../../../server/utils/map-pins', () => ({
  setPinAudience: setPinAudienceMock
}))

const { broadcastMapVisibilityChangedMock } = vi.hoisted(() => ({
  broadcastMapVisibilityChangedMock: vi.fn()
}))

vi.mock('../../../../../server/utils/map-realtime-bridge', () => ({
  broadcastMapVisibilityChanged: broadcastMapVisibilityChangedMock
}))

const { listMembersForWorldMock } = vi.hoisted(() => ({
  listMembersForWorldMock: vi.fn()
}))

vi.mock('../../../../../server/utils/world-memberships', () => ({
  listMembersForWorld: listMembersForWorldMock
}))

vi.mock('../../../../../server/utils/map-pin-reveal', () => ({
  // Linked reveal has its own suite (map-pin-linked-content.test.ts); here the pin's setting is off.
  loadPinRevealContext: vi.fn(async () => ({ revealLinkedContent: false })),
  applyLinkedReveal: vi.fn(async () => []),
  linkedRevealComplete: vi.fn(() => true)
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  readBody: (event: any) => Promise.resolve(event?.context?.body || {}),
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../../server/api/map-pins/[pinId]/visibility.post')

const WORLD_ID = '5'
const MAP_ID = 'map-1'
const PIN_ID = 'pin-1'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null, body: any = {}): H3Event {
  return { context: { params: { pinId: PIN_ID }, body, principal: p } } as unknown as H3Event
}

// Queues the three directusServiceRequest calls this route's own
// happy-path makes, in order: pin lookup, this route's own map lookup
// (for worldId), then requireMapVisibilityWriteAccess's internal
// loadMapVisibilityInfo (a DIFFERENT query shape -- filter-based, `data`
// as an array -- see map-visibility.ts's own `loadMapVisibilityInfo`).
function mockHappyPathLookups(mapOverrides: Record<string, unknown> = {}) {
  directusServiceRequestMock
    .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
    .mockResolvedValueOnce({ data: { id: MAP_ID, world: Number(WORLD_ID) } })
    .mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID), visibility: null, layer_visibility: null, ...mapOverrides }] })
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  setPinAudienceMock.mockReset().mockResolvedValue({ visibility: 'private', accountIds: null })
  broadcastMapVisibilityChangedMock.mockReset()
  listMembersForWorldMock.mockReset().mockResolvedValue([])
})

describe('POST /api/map-pins/:pinId/visibility', () => {
  it('missing pinId: 400', async () => {
    await expect(handler({ context: { params: {}, body: {}, principal: principal({}) } } as unknown as H3Event))
      .rejects.toMatchObject({ statusCode: 400 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
  })

  it('pin does not exist: 404, nothing written', async () => {
    directusServiceRequestMock.mockResolvedValueOnce({ data: null })
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, { audience: { mode: 'gm-only' } }))).rejects.toMatchObject({ statusCode: 404 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
  })

  it('a Player (world.read only): 403 before any write, delegated entirely to requireMapVisibilityWriteAccess', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.read'] })
    await expect(handler(event(p, { audience: { mode: 'gm-only' } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('a Worldbuilder (world.map.edit, NOT world.character.edit_any): 403 -- narrower gate than the ordinary pin PATCH route uses', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.map.edit', 'world.scene.edit', 'world.read'] })
    await expect(handler(event(p, { audience: { mode: 'gm-only' } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
  })

  it('rejects an invalid audience.mode', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, { audience: { mode: 'nonsense' } }))).rejects.toMatchObject({ statusCode: 400 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
  })

  it('rejects a missing audience.mode (no audience given at all)', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, {}))).rejects.toMatchObject({ statusCode: 400 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
  })

  it('Owner/GM sets the pin to GM-only, broadcasts a pins-scope signal, and reports the resolved audience', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    setPinAudienceMock.mockResolvedValue({ visibility: 'private', accountIds: null })

    const result = await handler(event(p, { audience: { mode: 'gm-only' } }))

    expect(setPinAudienceMock).toHaveBeenCalledWith(PIN_ID, { visibility: 'private', accountIds: null })
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith(WORLD_ID, 'pins')
    expect(result).toMatchObject({ success: true, pinId: PIN_ID, audience: { mode: 'gm-only' } })
  })

  it('writes \'world\' and reports it back', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    setPinAudienceMock.mockResolvedValue({ visibility: 'world', accountIds: null })

    const result = await handler(event(p, { audience: { mode: 'world' } }))

    expect(setPinAudienceMock).toHaveBeenCalledWith(PIN_ID, { visibility: 'world', accountIds: null })
    expect(result).toMatchObject({ success: true, pinId: PIN_ID, audience: { mode: 'world' } })
  })

  it('writes \'inherit\' (clears back to map inheritance) and reports it back', async () => {
    mockHappyPathLookups()
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    setPinAudienceMock.mockResolvedValue({ visibility: null, accountIds: null })

    const result = await handler(event(p, { audience: { mode: 'inherit' } }))

    expect(setPinAudienceMock).toHaveBeenCalledWith(PIN_ID, { visibility: null, accountIds: null })
    expect(result).toMatchObject({ success: true, pinId: PIN_ID, audience: { mode: 'inherit' } })
  })

  describe('specific-players', () => {
    it('writes the given accountIds once every one of them is a member of this World', async () => {
      mockHappyPathLookups()
      const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
      listMembersForWorldMock.mockResolvedValue([
        { id: 'm1', worldId: WORLD_ID, accountId: 'acct-player-a', role: 'player', displayName: 'Player A', createdAt: null }
      ])
      setPinAudienceMock.mockResolvedValue({ visibility: 'specific', accountIds: ['acct-player-a'] })

      const result = await handler(event(p, { audience: { mode: 'specific-players', accountIds: ['acct-player-a'] } }))

      expect(listMembersForWorldMock).toHaveBeenCalledWith(WORLD_ID)
      expect(setPinAudienceMock).toHaveBeenCalledWith(PIN_ID, { visibility: 'specific', accountIds: ['acct-player-a'] })
      expect(result).toMatchObject({
        success: true,
        pinId: PIN_ID,
        audience: { mode: 'specific-players', accountIds: ['acct-player-a'] }
      })
    })

    it('deduplicates the given accountIds before validating/writing', async () => {
      mockHappyPathLookups()
      const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
      listMembersForWorldMock.mockResolvedValue([
        { id: 'm1', worldId: WORLD_ID, accountId: 'acct-player-a', role: 'player', displayName: 'Player A', createdAt: null }
      ])
      setPinAudienceMock.mockResolvedValue({ visibility: 'specific', accountIds: ['acct-player-a'] })

      await handler(event(p, { audience: { mode: 'specific-players', accountIds: ['acct-player-a', 'acct-player-a'] } }))

      expect(setPinAudienceMock).toHaveBeenCalledWith(PIN_ID, { visibility: 'specific', accountIds: ['acct-player-a'] })
    })

    it('an empty roster is accepted (valid transient state while the GM is still picking)', async () => {
      mockHappyPathLookups()
      const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
      listMembersForWorldMock.mockResolvedValue([])
      setPinAudienceMock.mockResolvedValue({ visibility: 'specific', accountIds: [] })

      const result = await handler(event(p, { audience: { mode: 'specific-players', accountIds: [] } }))

      expect(setPinAudienceMock).toHaveBeenCalledWith(PIN_ID, { visibility: 'specific', accountIds: [] })
      expect(result).toMatchObject({ success: true, pinId: PIN_ID, audience: { mode: 'specific-players', accountIds: [] } })
    })

    it('rejects an accountId that is not a member of this World, and writes nothing', async () => {
      mockHappyPathLookups()
      const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
      listMembersForWorldMock.mockResolvedValue([
        { id: 'm1', worldId: WORLD_ID, accountId: 'acct-player-a', role: 'player', displayName: 'Player A', createdAt: null }
      ])

      await expect(
        handler(event(p, { audience: { mode: 'specific-players', accountIds: ['acct-player-a', 'acct-stranger'] } }))
      ).rejects.toMatchObject({ statusCode: 400 })
      expect(setPinAudienceMock).not.toHaveBeenCalled()
      expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
    })
  })

  it('a World A session cannot write visibility on a pin belonging to a World B map', async () => {
    directusServiceRequestMock
      .mockResolvedValueOnce({ data: { id: PIN_ID, map_id: MAP_ID } })
      .mockResolvedValueOnce({ data: { id: MAP_ID, world: 999 } })
    const p = principal({ [WORLD_ID]: ['world.character.edit_any'] })
    await expect(handler(event(p, { audience: { mode: 'gm-only' } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(setPinAudienceMock).not.toHaveBeenCalled()
  })
})
