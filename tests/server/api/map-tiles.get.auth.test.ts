// READ-VISIBILITY POLICY pass. GET /api/map-tiles/:mapId/:z/:x/:y carried
// no World id and derived none -- no requireCapability, no principal
// read, no map-ownership lookup. Covers the derived-World authorization
// this pass adds, plus the Cache-Control correction (public -> private)
// so a shared/intermediate cache cannot serve a tile across the
// authorization boundary this pass adds.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const { readFileMock } = vi.hoisted(() => ({
  readFileMock: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  readFile: readFileMock
}))

const setHeaderMock = vi.fn()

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
  setHeaderMock.mockReset()
  vi.stubGlobal('setHeader', setHeaderMock)
})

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

  it('authorized member: tile bytes returned with a PRIVATE (not public) long-lived Cache-Control', async () => {
    const p = principal({ [WORLD_ID]: ['world.read'] })
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: MAP_ID, world: Number(WORLD_ID) }] })

    const result = await handler(event(p))
    expect(result).toEqual(Buffer.from('fake-tile-bytes'))
    expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'Cache-Control', expect.stringContaining('private'))
    expect(setHeaderMock).not.toHaveBeenCalledWith(expect.anything(), 'Cache-Control', expect.stringContaining('public'))
  })
})
