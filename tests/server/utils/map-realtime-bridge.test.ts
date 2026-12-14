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
  broadcastMapVisibilityChanged,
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
})
