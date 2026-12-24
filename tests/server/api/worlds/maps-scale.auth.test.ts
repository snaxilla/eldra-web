// PUT/DELETE /api/worlds/:id/maps/:mapId/scale: gated like every Map write
// (requireMapEditWriteAccess is mocked wholesale -- its own policy is covered in
// tests/server/utils/map-visibility.test.ts); this file is the route's own
// wiring: nothing is written before authorization passes, `expected` is
// required, and a successful write tells connected viewers to re-read the map.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

const { requireEditMock, saveMock, clearMock, broadcastMock } = vi.hoisted(() => ({
  requireEditMock: vi.fn(), saveMock: vi.fn(), clearMock: vi.fn(), broadcastMock: vi.fn()
}))
vi.mock('../../../../server/utils/map-visibility', () => ({ requireMapEditWriteAccess: requireEditMock }))
vi.mock('../../../../server/utils/map-scale', async () => {
  const actual = await vi.importActual<typeof import('../../../../server/utils/map-scale')>('../../../../server/utils/map-scale')
  return { ...actual, saveMapScale: saveMock, clearMapScale: clearMock }
})
vi.mock('../../../../server/utils/map-realtime-bridge', () => ({ broadcastMapVisibilityChanged: broadcastMock }))

vi.hoisted(() => Object.assign(globalThis, {
  defineEventHandler: <T>(handler: T) => handler,
  getRouterParam: (event: { context?: { params?: Record<string, string | undefined> } }, name: string) => event?.context?.params?.[name],
  readBody: (event: { context?: { body?: unknown } }) => Promise.resolve(event?.context?.body),
  createError: (input: { statusCode: number, statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: put } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/scale.put')
const { default: del } = await import('../../../../server/api/worlds/[id]/maps/[mapId]/scale.delete')

const ev = (world: string | undefined, map: string | undefined, body: unknown) =>
  ({ context: { params: { id: world, mapId: map }, principal: { accountId: 'a' }, body } }) as unknown as H3Event
const body = { pointA: { x: 0, y: 0 }, pointB: { x: 10, y: 0 }, distance: 5, unit: 'ft', extent: { width: 100, height: 100 }, expected: null }

beforeEach(() => {
  requireEditMock.mockReset().mockResolvedValue({ id: 'm', worldId: '5' })
  saveMock.mockReset().mockResolvedValue({ metersPerUnit: 0.15, displayUnit: 'ft', extentWidth: 100, extentHeight: 100 })
  clearMock.mockReset().mockResolvedValue(undefined)
  broadcastMock.mockReset()
})

describe('PUT scale', () => {
  it('missing ids: 400 before anything else', async () => {
    await expect(put(ev(undefined, 'm', body))).rejects.toMatchObject({ statusCode: 400 })
    expect(requireEditMock).not.toHaveBeenCalled()
  })
  it.each([[401], [403], [404]])('an authorization failure (%i) writes nothing and broadcasts nothing', async (code) => {
    requireEditMock.mockRejectedValueOnce(Object.assign(new Error('no'), { statusCode: code }))
    await expect(put(ev('5', 'm', body))).rejects.toMatchObject({ statusCode: code })
    expect(saveMock).not.toHaveBeenCalled(); expect(broadcastMock).not.toHaveBeenCalled()
  })
  it('requires `expected` (absent is 400) and a body', async () => {
    const { expected: _drop, ...noExpected } = body
    await expect(put(ev('5', 'm', noExpected))).rejects.toMatchObject({ statusCode: 400 })
    await expect(put(ev('5', 'm', undefined))).rejects.toMatchObject({ statusCode: 400 })
    expect(saveMock).not.toHaveBeenCalled()
  })
  it('saves, then broadcasts the map scope to the World', async () => {
    const res = await put(ev('5', 'm', body))
    expect(saveMock).toHaveBeenCalledWith(expect.objectContaining({ mapId: 'm', expected: null }))
    expect(broadcastMock).toHaveBeenCalledWith('5', 'map')
    expect(res).toMatchObject({ success: true, scale: { displayUnit: 'ft' } })
  })
  it('a failed save (409/400) broadcasts nothing', async () => {
    saveMock.mockRejectedValueOnce(Object.assign(new Error('conflict'), { statusCode: 409 }))
    await expect(put(ev('5', 'm', body))).rejects.toMatchObject({ statusCode: 409 })
    expect(broadcastMock).not.toHaveBeenCalled()
  })
})

describe('DELETE scale', () => {
  it('is gated identically and writes nothing for a Player', async () => {
    requireEditMock.mockRejectedValueOnce(Object.assign(new Error('no'), { statusCode: 403 }))
    await expect(del(ev('5', 'm', { expected: 0.1 }))).rejects.toMatchObject({ statusCode: 403 })
    expect(clearMock).not.toHaveBeenCalled()
  })
  it('requires `expected`; clears and broadcasts', async () => {
    await expect(del(ev('5', 'm', {}))).rejects.toMatchObject({ statusCode: 400 })
    await del(ev('5', 'm', { expected: 0.1 }))
    expect(clearMock).toHaveBeenCalledWith({ mapId: 'm', expected: 0.1 })
    expect(broadcastMock).toHaveBeenCalledWith('5', 'map')
  })
})
