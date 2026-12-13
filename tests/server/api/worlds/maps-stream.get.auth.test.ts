// GET /api/worlds/:id/maps/stream -- Player World Map live updates pass.
// Mirrors the auth-boundary shape every other route in this pass already
// tests. Only the three REJECTION paths (400/401/403) are exercised here
// -- the success path holds the HTTP response open via
// `await new Promise(...)` that resolves only on 'close'/'aborted' (see
// the route's own header, mirroring
// server/api/worlds/[id]/rolls/stream.get.ts, which has no dedicated test
// file for the identical reason), so it is not driven through this
// handler-level test; registerMapRealtimeClient/mapRealtimeBridgeStatus
// are mocked here purely so importing the route never touches the real
// in-process bridge, not because this file exercises the open-connection
// behavior itself.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

const { requireCapabilityMock } = vi.hoisted(() => ({ requireCapabilityMock: vi.fn() }))

vi.mock('../../../../server/utils/authorization', () => ({
  requireCapability: requireCapabilityMock
}))

const { registerMapRealtimeClientMock, mapRealtimeBridgeStatusMock } = vi.hoisted(() => ({
  registerMapRealtimeClientMock: vi.fn(() => () => {}),
  mapRealtimeBridgeStatusMock: vi.fn(() => ({ transport: 'eldra-local-sse', clients: 0 }))
}))

vi.mock('../../../../server/utils/map-realtime-bridge', () => ({
  registerMapRealtimeClient: registerMapRealtimeClientMock,
  mapRealtimeBridgeStatus: mapRealtimeBridgeStatusMock
}))

vi.hoisted(() => Object.assign(globalThis as any, {
  defineEventHandler: (handler: any) => handler,
  getRouterParam: (event: any, name: string) => event?.context?.params?.[name],
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

const { default: handler } = await import('../../../../server/api/worlds/[id]/maps/stream.get')

const WORLD_ID = '5'

function event(worldId: string | undefined, principal: unknown): H3Event {
  return { context: { params: { id: worldId }, principal } } as unknown as H3Event
}

beforeEach(() => {
  requireCapabilityMock.mockReset()
  registerMapRealtimeClientMock.mockReset().mockReturnValue(() => {})
  mapRealtimeBridgeStatusMock.mockReset().mockReturnValue({ transport: 'eldra-local-sse', clients: 0 })
})

describe('GET /api/worlds/:id/maps/stream -- rejection paths', () => {
  it('missing world id: 400, no capability check attempted', async () => {
    await expect(handler(event(undefined, { accountId: 'acct-1' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(requireCapabilityMock).not.toHaveBeenCalled()
  })

  it('unauthenticated caller: 401, before any capability check', async () => {
    await expect(handler(event(WORLD_ID, null))).rejects.toMatchObject({ statusCode: 401 })
    expect(requireCapabilityMock).not.toHaveBeenCalled()
  })

  it('a caller lacking world.read: 403, delegated entirely to requireCapability, connection never registered', async () => {
    requireCapabilityMock.mockImplementation(() => {
      throw Object.assign(new Error('Missing capability'), { statusCode: 403 })
    })
    await expect(handler(event(WORLD_ID, { accountId: 'acct-1' }))).rejects.toMatchObject({ statusCode: 403 })
    expect(registerMapRealtimeClientMock).not.toHaveBeenCalled()
  })
})
