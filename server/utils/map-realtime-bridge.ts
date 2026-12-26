// Map/layer/pin visibility realtime invalidation -- Player World Map live
// updates pass.
//
// STRUCTURALLY IDENTICAL to server/utils/roll-realtime-bridge.ts, per this
// task's own instruction to check Eldra's existing live-update
// infrastructure first and reuse it: an in-process `Map` of connected SSE
// clients scoped by World, a `register*`/`broadcast*` pair, and a
// `*BridgeStatus` status getter. Same `transport: 'eldra-local-sse'` label,
// same register-returns-an-unregister-closure shape, same "swallow a
// client's own send() failure so one dead connection cannot break the
// broadcast to every other client" discipline.
//
// ONE DELIBERATE DIFFERENCE from the roll bridge: the roll bridge's
// broadcast payload carries the roll ITSELF (its own `canDeliverToClient`
// decides who may see the roll's own content). This bridge's payload NEVER
// carries any map/layer/pin content at all -- this task's own instruction
// is explicit: "Don't send hidden IDs, names, coordinates, geometry, or
// artwork URLs in update messages." A broadcast here is a bare invalidation
// signal (worldId + which kind of thing changed + a timestamp) telling
// every client connected to that World "go re-fetch through the routes you
// already call" -- `requireMapReadAccess`/`isLayerReadable`/
// `mayReadRecord` (the real authorization) run again, for real, on each
// client's own next GET. This also sidesteps a subtler leak a per-map
// payload would risk: naming a specific hidden map's id to a client who
// cannot read it would itself disclose that map's existence. Broadcasting
// nothing but "something in World W changed" avoids that question
// entirely -- every connected client decides what it can see by calling
// the existing authorized routes, never by being told.
//
// NO BUSINESS LOGIC BEYOND DELIVERY. This module never loads a map, a
// layer object, or a pin, and never decides what changed or why -- it only
// tells already-connected clients, scoped to the right World, that SOME
// visibility-relevant write just happened for one of three cause areas.

// Map Pin Configuration pass -- 'pin-settings' is intentionally a SIBLING
// scope, not folded into 'pins': 'pins' means "the pin ROWS for the
// active map changed" (map-scoped), while 'pin-settings' means "this
// World's shared Pin Types/Marker Styles/Colors catalog changed"
// (World-scoped, independent of which map is active). Conflating them
// would make the client's map-scoped refetch-planning logic
// (resolveMapVisibilityRefetchPlan) -- which deliberately skips refetching
// when the active map just changed, since a map change already triggers
// its own fetch -- incorrectly skip a catalog refresh too.
// 'layer-stack' = the authored layer list/order/membership/properties changed
// (carries no layer names or ids -- clients refetch through the authorized
// routes, exactly like every other scope).
export type MapVisibilityChangeScope = 'map' | 'layer-objects' | 'pins' | 'pin-settings' | 'layer-stack' | 'tokens' | 'area-templates'

type MapRealtimeClient = {
  id: string
  worldId: string
  send: (payload: any) => void
}

type BridgeState = {
  clients: Map<string, MapRealtimeClient>
  sequence: number
}

const GLOBAL_KEY = '__eldraMapRealtimeLocalEventBus'

function bridgeState(): BridgeState {
  const globalValue = globalThis as any

  if (!globalValue[GLOBAL_KEY]) {
    globalValue[GLOBAL_KEY] = {
      clients: new Map(),
      sequence: 0
    } satisfies BridgeState
  }

  return globalValue[GLOBAL_KEY] as BridgeState
}

function changePayload(worldId: string, scope: MapVisibilityChangeScope) {
  return {
    type: 'map-visibility-changed',
    transport: 'eldra-local-sse',
    worldId,
    scope,
    emittedAt: new Date().toISOString()
  }
}

// Delivers a bare invalidation signal to every currently connected client
// for this World. Never throws -- a single client's dead/closing
// connection (send() failing) must never prevent every OTHER connected
// client from being told to refetch, exactly matching
// roll-realtime-bridge.ts's own per-client try/catch.
export function broadcastMapVisibilityChanged(worldId: string | number, scope: MapVisibilityChangeScope): void {
  const state = bridgeState()
  const scopedWorldId = String(worldId)
  const payload = changePayload(scopedWorldId, scope)

  for (const client of state.clients.values()) {
    if (client.worldId !== scopedWorldId) continue

    try {
      client.send(payload)
    } catch {}
  }
}

// Registers one connected client and returns the unregister closure the
// SSE route calls on disconnect (request 'close'/'aborted') -- the exact
// register-returns-cleanup shape registerRollRealtimeClient already
// established.
export function registerMapRealtimeClient(input: {
  worldId: string | number
  send: (payload: any) => void
}): () => void {
  const state = bridgeState()
  const id = `client-${Date.now()}-${++state.sequence}-${Math.random().toString(36).slice(2, 8)}`

  const client: MapRealtimeClient = {
    id,
    worldId: String(input.worldId ?? ''),
    send: input.send
  }

  state.clients.set(id, client)

  return () => {
    state.clients.delete(id)
  }
}

export function mapRealtimeBridgeStatus() {
  const state = bridgeState()

  return {
    transport: 'eldra-local-sse',
    clients: state.clients.size,
    connected: true,
    connecting: false,
    subscribed: true,
    lastError: ''
  }
}
