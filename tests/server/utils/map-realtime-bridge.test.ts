// Unit tests for server/utils/map-realtime-bridge.ts -- Player World Map
// live updates pass.
//
// Pure, synchronous, in-memory logic -- no Directus, no h3, no real
// network -- exercised directly, the same way
// tests/server/utils/roll-realtime-bridge.test.ts exercises its own
// structural twin. The one rule genuinely worth proving here (beyond the
// structural mirror) is that a broadcast NEVER carries any map/layer/pin
// content -- only `worldId`/`scope`/`emittedAt` -- since that is this
// pass's own explicit "don't send hidden IDs, names, coordinates,
// geometry, or artwork URLs in update messages" requirement.

import { beforeEach, describe, expect, it } from 'vitest'
import {
  __setMapRealtimeDepsForTesting,
  broadcastMapVisibilityChanged,
  revalidateMapRealtimeWorld,
  sweepMapRealtimeClient,
  mapRealtimeBridgeStatus,
  registerMapRealtimeClient
} from '../../../server/utils/map-realtime-bridge'

// The bridge's own state lives on `globalThis`, matching
// roll-realtime-bridge.ts's exact "survive HMR/module re-evaluation"
// convention -- there is no reset export, so each test registers its own
// clients and unregisters them in its own cleanup.
function registerAndTrack(input: Parameters<typeof registerMapRealtimeClient>[0]) {
  const sends: any[] = []
  const unregister = registerMapRealtimeClient({
    ...input,
    send: (payload) => sends.push(payload)
  })
  return { sends, unregister }
}

describe('map-realtime-bridge', () => {
  let cleanups: Array<() => void> = []

  beforeEach(() => {
    for (const cleanup of cleanups) cleanup()
    cleanups = []
  })

  function register(input: Parameters<typeof registerMapRealtimeClient>[0]) {
    const result = registerAndTrack(input)
    cleanups.push(result.unregister)
    return result
  }

  it('delivers a map-visibility-changed signal to every connected client for that World', () => {
    const alice = register({ worldId: '5' })
    const bob = register({ worldId: '5' })

    broadcastMapVisibilityChanged('5', 'map')

    expect(alice.sends).toHaveLength(1)
    expect(bob.sends).toHaveLength(1)
  })

  it('the payload carries ONLY worldId/scope/emittedAt -- never a map id, layer id, pin id, name, coordinate, geometry, or artwork URL', () => {
    const client = register({ worldId: '5' })

    broadcastMapVisibilityChanged('5', 'layer-objects')

    expect(client.sends).toHaveLength(1)
    const payload = client.sends[0]
    expect(Object.keys(payload).sort()).toEqual(['emittedAt', 'scope', 'transport', 'type', 'worldId'])
    expect(payload).toMatchObject({ type: 'map-visibility-changed', transport: 'eldra-local-sse', worldId: '5', scope: 'layer-objects' })
    expect(typeof payload.emittedAt).toBe('string')
  })

  it('never delivers to a client connected to a different World', () => {
    const otherWorld = register({ worldId: '9' })

    broadcastMapVisibilityChanged('5', 'pins')

    expect(otherWorld.sends).toHaveLength(0)
  })

  it('a numeric worldId at the call site matches a client registered with the string form', () => {
    const client = register({ worldId: '5' })

    broadcastMapVisibilityChanged(5, 'map')

    expect(client.sends).toHaveLength(1)
  })

  it('reaches multiple connected clients for the same World with one broadcast call', () => {
    const clients = [register({ worldId: '5' }), register({ worldId: '5' }), register({ worldId: '5' })]

    broadcastMapVisibilityChanged('5', 'map')

    for (const client of clients) {
      expect(client.sends).toHaveLength(1)
    }
  })

  it('stops delivering to a client once its unregister function has been called', () => {
    const client = register({ worldId: '5' })

    broadcastMapVisibilityChanged('5', 'map')
    expect(client.sends).toHaveLength(1)

    client.unregister()
    broadcastMapVisibilityChanged('5', 'map')

    expect(client.sends).toHaveLength(1)
  })

  it('never lets one client\'s send() throwing prevent delivery to every other client', () => {
    const broken = registerMapRealtimeClient({
      worldId: '5',
      send: () => { throw new Error('connection reset') }
    })
    const healthy = register({ worldId: '5' })

    expect(() => broadcastMapVisibilityChanged('5', 'map')).not.toThrow()
    expect(healthy.sends).toHaveLength(1)
    broken()
  })

  it('delivers a pin-settings scope -- Map Pin Configuration pass, a sibling scope to pins (World-scoped catalog, not map-scoped rows)', () => {
    const client = register({ worldId: '5' })

    broadcastMapVisibilityChanged('5', 'pin-settings')

    expect(client.sends).toHaveLength(1)
    expect(client.sends[0]).toMatchObject({ scope: 'pin-settings' })
  })

  it('reports connected client count via mapRealtimeBridgeStatus', () => {
    register({ worldId: '5' })
    register({ worldId: '5' })

    const status = mapRealtimeBridgeStatus()

    expect(status.transport).toBe('eldra-local-sse')
    expect(status.clients).toBeGreaterThanOrEqual(2)
  })

  it('a managers-only broadcast reaches managers and never a Player or an unmarked client', () => {
    const manager = registerAndTrack({ worldId: 'w-aud', manager: true })
    const player = registerAndTrack({ worldId: 'w-aud', manager: false })
    const unmarked = registerAndTrack({ worldId: 'w-aud' })
    cleanups.push(manager.unregister, player.unregister, unmarked.unregister)

    broadcastMapVisibilityChanged('w-aud', 'encounters', 'managers')
    expect(manager.sends).toHaveLength(1)
    expect(player.sends).toHaveLength(0)
    expect(unmarked.sends).toHaveLength(0)

    broadcastMapVisibilityChanged('w-aud', 'encounters')
    expect(manager.sends).toHaveLength(2)
    expect(player.sends).toHaveLength(1)
    expect(unmarked.sends).toHaveLength(1)
  })

  describe('revalidation of already-connected streams', () => {
    let access: { member: boolean, manager: boolean }
    const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

    function connect(worldId: string, manager: boolean) {
      const sends: Array<{ scope: string }> = []
      const named: Array<{ name: string, payload: unknown }> = []
      let closed = false
      const registration = registerMapRealtimeClient({
        worldId, accountId: 'acct-1', manager,
        send: (payload) => sends.push(payload),
        sendNamed: (name, payload) => named.push({ name, payload }),
        close: () => { closed = true }
      })
      cleanups.push(registration.unregister)
      return { sends, named, isClosed: () => closed, id: registration.id }
    }

    beforeEach(() => {
      access = { member: true, manager: true }
      __setMapRealtimeDepsForTesting({ now: () => Date.now() + Math.random() * 0, resolveAccess: async () => ({ ...access }) })
    })

    it('a GM demoted to Player stops receiving manager-only signals and is told to re-read', async () => {
      const client = connect('w-demote', true)
      broadcastMapVisibilityChanged('w-demote', 'encounters', 'managers')
      await flush()
      expect(client.sends).toHaveLength(1)

      access = { member: true, manager: false }
      __setMapRealtimeDepsForTesting({ now: () => Date.now() + 10_000, resolveAccess: async () => ({ ...access }) })
      broadcastMapVisibilityChanged('w-demote', 'encounters', 'managers')
      await flush()
      // Only the bare, content-free "re-read" signal -- never the privileged one.
      expect(client.sends).toHaveLength(2)
      expect(client.sends[1]!.scope).toBe('encounters')
      broadcastMapVisibilityChanged('w-demote', 'encounters', 'managers')
      await flush()
      expect(client.sends).toHaveLength(2)
      expect(client.isClosed()).toBe(false)
    })

    it('a member removed from the World gets access-lost and nothing else, and the stream ends', async () => {
      const client = connect('w-removed', false)
      access = { member: false, manager: false }
      broadcastMapVisibilityChanged('w-removed', 'tokens')
      await flush()
      expect(client.sends).toHaveLength(0)
      expect(client.named.map((n) => n.name)).toEqual(['access-lost'])
      expect(client.isClosed()).toBe(true)
      expect(mapRealtimeBridgeStatus().clients).toBeGreaterThanOrEqual(0)
    })

    it('a membership change is applied immediately, with no event and no sweep', async () => {
      const client = connect('w-now', true)
      access = { member: false, manager: false }
      revalidateMapRealtimeWorld('w-now')
      await flush()
      expect(client.named.map((n) => n.name)).toEqual(['access-lost'])
      expect(client.isClosed()).toBe(true)
    })

    it('the periodic sweep catches a removal that produced no event', async () => {
      const client = connect('w-sweep', true)
      access = { member: false, manager: false }
      __setMapRealtimeDepsForTesting({ now: () => Date.now() + 10_000, resolveAccess: async () => ({ ...access }) })
      expect(await sweepMapRealtimeClient(client.id)).toBe(false)
      expect(client.named.map((n) => n.name)).toEqual(['access-lost'])
    })

    it('a stream older than the maximum age is told to reconnect through full authentication', async () => {
      const client = connect('w-age', false)
      __setMapRealtimeDepsForTesting({ now: () => Date.now() + 11 * 60 * 1000, resolveAccess: async () => ({ ...access }) })
      expect(await sweepMapRealtimeClient(client.id)).toBe(false)
      expect(client.named.map((n) => n.name)).toEqual(['reconnect'])
    })
  })
})
