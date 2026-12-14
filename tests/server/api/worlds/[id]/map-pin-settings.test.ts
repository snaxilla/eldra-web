// Route tests for GET/PATCH /api/worlds/:id/map-pin-settings (Map Pin
// Configuration pass). requireCapability/can run for REAL so these prove
// the routes are wired to the authorization module: every World member may
// read the catalog (needed to resolve a pin's icon/color), only
// `world.settings.edit` (Owner/GM) may change it -- satisfying the task's
// own "Confirm unauthorized users cannot modify configuration through
// direct API requests" verification step. Persistence is mocked (covered
// by tests/server/utils/map-pin-settings.test.ts).
//
// `broadcastMapVisibilityChanged` is mocked and asserted the same way
// tests/server/api/map-pins/[pinId]/visibility.post.test.ts already
// proves its own 'pins' broadcast -- this route's own live-delivery half
// of the Map Pin Configuration pass (see map-pin-settings.patch.ts's own
// header).

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { loadMock, saveMock, broadcastMapVisibilityChangedMock } = vi.hoisted(() => ({
  loadMock: vi.fn(),
  saveMock: vi.fn(),
  broadcastMapVisibilityChangedMock: vi.fn()
}))

vi.mock('../../../../../server/utils/map-pin-settings', async () => {
  const actual = await vi.importActual<any>('../../../../../server/utils/map-pin-settings')
  return {
    ...actual,
    loadMapPinSettings: loadMock,
    saveMapPinSettings: saveMock
  }
})

vi.mock('../../../../../server/utils/map-realtime-bridge', () => ({
  broadcastMapVisibilityChanged: broadcastMapVisibilityChangedMock
}))

// These routes use Nitro auto-imports (like presentation-settings.*.ts),
// which do not exist under plain Vitest; stub them with h3's observable
// contract.
vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event.context.params?.[name],
  readBody: async (event: any) => event._requestBody,
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

// server/utils/authorization.ts imports createError from 'h3'. Provide it
// directly so this test does not depend on h3 being resolvable from tests/
// (it is a transitive dependency, not a direct one).
vi.mock('h3', () => ({
  createError: (globalThis as any).createError
}))

import getHandler from '../../../../../server/api/worlds/[id]/map-pin-settings.get'
import patchHandler from '../../../../../server/api/worlds/[id]/map-pin-settings.patch'
import type { Principal } from '../../../../../server/utils/authorization'

function principal(worldId: string, caps: string[]): Principal {
  return {
    accountId: 'account-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(caps as any)]]),
    accountLookupKeys: []
  }
}

function fakeEvent(worldId: string, p: Principal | null, body?: unknown): any {
  return { context: { principal: p, params: { id: worldId } }, _requestBody: body }
}

const gm = principal('5', ['world.read', 'world.settings.edit'])
const player = principal('5', ['world.read', 'world.roll.execute'])
const worldbuilder = principal('5', ['world.read', 'world.map.edit'])

const fakeSettings = { pinTypes: [{ id: 'dungeon', label: 'Dungeon' }], markerStyles: [], pinColors: [] }

beforeEach(() => {
  loadMock.mockReset().mockResolvedValue(fakeSettings)
  saveMock.mockReset().mockImplementation(async (worldId: string, patch: any) => ({ ...fakeSettings, ...patch }))
  broadcastMapVisibilityChangedMock.mockReset()
})

describe('GET /api/worlds/:id/map-pin-settings', () => {
  it('lets a Player read the catalog (needed to resolve any pin icon/color/label)', async () => {
    await expect(getHandler(fakeEvent('5', player))).resolves.toMatchObject(fakeSettings)
  })

  it('401s without a principal and 403s for a non-member', async () => {
    await expect(getHandler(fakeEvent('5', null))).rejects.toMatchObject({ statusCode: 401 })
    await expect(getHandler(fakeEvent('5', principal('9', ['world.read'])))).rejects.toMatchObject({ statusCode: 403 })
    expect(loadMock).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/worlds/:id/map-pin-settings', () => {
  it('lets the GM (world.settings.edit) save the catalog', async () => {
    const patch = { pinColors: [{ id: '#3b82f6', label: 'Blue', hex: '#3b82f6' }] }
    const result = await patchHandler(fakeEvent('5', gm, patch))
    expect(saveMock).toHaveBeenCalledWith('5', patch)
    expect(result).toMatchObject(patch)
  })

  it('broadcasts a pin-settings scope on a successful save -- live delivery to every already-connected client', async () => {
    await patchHandler(fakeEvent('5', gm, { pinTypes: [] }))
    expect(broadcastMapVisibilityChangedMock).toHaveBeenCalledWith('5', 'pin-settings')
  })

  it('forbids a Player from changing the catalog', async () => {
    await expect(patchHandler(fakeEvent('5', player, { pinTypes: [] }))).rejects.toMatchObject({ statusCode: 403 })
    expect(saveMock).not.toHaveBeenCalled()
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('forbids a Worldbuilder (world.map.edit, but not world.settings.edit) from changing the catalog', async () => {
    await expect(patchHandler(fakeEvent('5', worldbuilder, { pinTypes: [] }))).rejects.toMatchObject({ statusCode: 403 })
    expect(saveMock).not.toHaveBeenCalled()
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed patch body with 400 and writes nothing', async () => {
    await expect(patchHandler(fakeEvent('5', gm, { pinTypes: 'not-an-array' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(saveMock).not.toHaveBeenCalled()
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })

  it('does not broadcast when the save itself fails', async () => {
    saveMock.mockRejectedValueOnce(Object.assign(new Error('Save failed'), { statusCode: 400 }))
    await expect(patchHandler(fakeEvent('5', gm, { pinTypes: [] }))).rejects.toMatchObject({ statusCode: 400 })
    expect(broadcastMapVisibilityChangedMock).not.toHaveBeenCalled()
  })
})
