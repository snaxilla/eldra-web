// READ-VISIBILITY POLICY pass. GET /api/map-tiles/:mapId/:z/:x/:y carried
// no World id and derived none -- no requireCapability, no principal
// read, no map-ownership lookup. Covers the derived-World authorization
// this pass adds, plus the Cache-Control correction (public -> private)
// so a shared/intermediate cache cannot serve a tile across the
// authorization boundary this pass adds.
//
// REVOCATION CORRECTION (map/overlay visibility pass): the original
// assertion here only demanded `private` and tolerated a long-lived
// `max-age`. That was not enough: tile BYTES are immutable but a tile's
// AUTHORIZATION is not, so a year-long stored copy survived a GM hiding
// the map. The policy is now `private, no-cache, must-revalidate` + ETag,
// and these tests assert the revalidate directives directly, plus the
// 304 path and the `no-store` on a denial (so a refusal is not itself
// cached and does not delay the reverse, map-revealed direction).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { readFileMock, statMock } = vi.hoisted(() => ({
  readFileMock: vi.fn(),
  statMock: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  readFile: readFileMock,
  stat: statMock
}))

const setHeaderMock = vi.fn()
const setResponseStatusMock = vi.fn()
let requestHeaders: Record<string, string> = {}

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../server/api/map-tiles/[mapId]/[z]/[x]/[y].get')

const WORLD_ID = '5'
const MAP_ID = 'map-1'

function principal(worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId: 'acct-1',
    accountLookupKeys: ['acct-1'],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

function event(p: Principal | null): H3Event {
  return {
    context: { params: { mapId: MAP_ID, z: '1', x: '2', y: '3' }, principal: p },
    node: { req: {}, res: {} }
  } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  readFileMock.mockReset().mockResolvedValue(Buffer.from('fake-tile-bytes'))
  statMock.mockReset().mockResolvedValue({ size: 15, mtimeMs: 1700000000123 })
  setHeaderMock.mockReset()
  setResponseStatusMock.mockReset()
  requestHeaders = {}
  vi.stubGlobal('setHeader', setHeaderMock)
  vi.stubGlobal('setResponseStatus', setResponseStatusMock)
  vi.stubGlobal('getHeader', (_event: any, name: string) => requestHeaders[String(name).toLowerCase()])
})

/** The ETag the route derives from the stubbed stat() above. */
const EXPECTED_ETAG = '"15-1700000000123"'

describe('GET /api/map-tiles/:mapId/:z/:x/:y -- derived-World authorization boundary', () => {
  it('unauthenticated caller: 401, no backend/file read attempted', async () => {
    await expect(handler(event(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(readFileMock).not.toHaveBeenCalled()
  })

  it('map does not exist: 404, no file read attempted', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [] })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 404 })
    expect(readFileMock).not.toHaveBeenCalled()
  })

  it('authenticated, but not a member of the map\'s OWN World: 403, no file read attempted', async () => {
    const p = principal({ '999': ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })
    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 403 })
    expect(readFileMock).not.toHaveBeenCalled()
  })

  it('authorized member: tile bytes returned, PRIVATE (not public) and revalidated before reuse', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })

    const result = await handler(event(p))
    expect(result).toEqual(Buffer.from('fake-tile-bytes'))

    const cacheControl = setHeaderMock.mock.calls.find((call) => call[1] === 'Cache-Control')?.[2]
    expect(cacheControl).toContain('private')
    expect(cacheControl).not.toContain('public')
    // The revocation correction: no stored copy may be reused without
    // this route (and its authorization check) running again.
    expect(cacheControl).toContain('no-cache')
    expect(cacheControl).toContain('must-revalidate')
    expect(cacheControl).not.toContain('immutable')
    expect(cacheControl).not.toMatch(/max-age=\d{5,}/)
    expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'ETag', EXPECTED_ETAG)
  })

  it('still-authorized revalidation: 304 with no tile bytes re-sent', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })
    requestHeaders['if-none-match'] = EXPECTED_ETAG

    const result = await handler(event(p))
    expect(result).toBeNull()
    expect(setResponseStatusMock).toHaveBeenCalledWith(expect.anything(), 304)
    expect(readFileMock).not.toHaveBeenCalled()
  })

  it('denial is never cached: a refused caller presenting the old ETag gets 404 with no-store, not 304', async () => {
    // The map is now hidden (private, and this caller is not Owner/GM),
    // so the stale ETag must not be honoured.
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), visibility: 'private' }]
    })
    requestHeaders['if-none-match'] = EXPECTED_ETAG

    await expect(handler(event(p))).rejects.toMatchObject({ statusCode: 404 })
    expect(setResponseStatusMock).not.toHaveBeenCalled()
    expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'Cache-Control', 'no-store')
    expect(statMock).not.toHaveBeenCalled()
    expect(readFileMock).not.toHaveBeenCalled()
  })

  it('Owner/GM still reads a hidden map\'s tiles', async () => {
    const p = principal({ [WORLD_ID]: ['world.read', 'world.character.edit_any'] })
    directusServiceRequestMock.mockResolvedValueOnce({
      data: [{ id: MAP_ID, world: Number(WORLD_ID), visibility: 'private' }]
    })

    const result = await handler(event(p))
    expect(result).toEqual(Buffer.from('fake-tile-bytes'))
  })
})
