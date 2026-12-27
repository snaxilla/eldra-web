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
// 'encounters' = the encounter roster/turn state changed (signal-only, like every
// other scope; clients refetch their own filtered encounter view).
import type { StreamSession } from './stream-session'

export type MapVisibilityChangeScope = 'map' | 'layer-objects' | 'pins' | 'pin-settings' | 'layer-stack' | 'tokens' | 'area-templates' | 'encounters'

// Who a signal is delivered to. 'managers' = connections that held
// `world.session.run` when they connected (used when an encounter change is
// invisible to Players, so a hidden-only change never nudges a Player client).
export type MapRealtimeAudience = 'all' | 'managers'

type MapRealtimeClient = {
  id: string
  worldId: string
  manager: boolean
  send: (payload: MapChangePayload) => void
  // Present on real streams. A client registered without an account (unit
  // tests, internal listeners) is delivered to synchronously and never
  // revalidated.
  accountId?: string
  openedAt: number
  sendNamed?: (eventName: string, payload: Record<string, unknown>) => void
  close?: () => void
  session?: StreamSession
  sessionCheckedAt: number
  sessionErrors: number
}

export type MapChangePayload = {
  type: 'map-visibility-changed'
  transport: 'eldra-local-sse'
  worldId: string
  scope: MapVisibilityChangeScope
  emittedAt: string
}

// What a connected account may do RIGHT NOW (not when it connected).
export type MapRealtimeAccess = { member: boolean, manager: boolean }

export type MapRealtimeDeps = {
  resolveAccess: (accountId: string, worldId: string) => Promise<MapRealtimeAccess>
  now: () => number
}

type BridgeState = {
  clients: Map<string, MapRealtimeClient>
  sequence: number
  deps: MapRealtimeDeps | null
  // Absorbs a burst of deliveries for one account; never longer than this.
  accessCache: Map<string, { at: number, value: Promise<MapRealtimeAccess> }>
}

export const MAP_STREAM_MAX_AGE_MS = 10 * 60 * 1000
const ACCESS_TTL_MS = 1000
const SESSION_RECHECK_MS = 15_000
const SESSION_ERRORS_BEFORE_REFRESH = 3

const GLOBAL_KEY = '__eldraMapRealtimeLocalEventBus'

function bridgeState(): BridgeState {
  const globalValue = globalThis as unknown as Record<string, BridgeState>

  if (!globalValue[GLOBAL_KEY]) {
    globalValue[GLOBAL_KEY] = {
      clients: new Map(),
      sequence: 0,
      deps: null,
      accessCache: new Map()
    } satisfies BridgeState
  }

  return globalValue[GLOBAL_KEY]!
}

function changePayload(worldId: string, scope: MapVisibilityChangeScope): MapChangePayload {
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
export function broadcastMapVisibilityChanged(
  worldId: string | number,
  scope: MapVisibilityChangeScope,
  audience: MapRealtimeAudience = 'all'
): void {
  const state = bridgeState()
  const scopedWorldId = String(worldId)
  const payload = changePayload(scopedWorldId, scope)

  for (const client of [...state.clients.values()]) {
    if (client.worldId !== scopedWorldId) continue
    if (!client.accountId) {
      // Not an account-bound stream: no access to revalidate.
      if (audience === 'managers' && !client.manager) continue
      safeSend(client, payload)
      continue
    }
    // Account-bound streams are revalidated BEFORE anything is delivered.
    void deliverChecked(client, payload, audience).catch(() => {})
  }
}

function safeSend(client: MapRealtimeClient, payload: MapChangePayload) {
  try {
    client.send(payload)
  } catch { /* one dead connection must not affect the others */ }
}

function safeNamed(client: MapRealtimeClient, eventName: string, payload: Record<string, unknown>) {
  try {
    client.sendNamed?.(eventName, payload)
  } catch { /* same */ }
}

async function realDeps(): Promise<MapRealtimeDeps> {
  const s = bridgeState()
  if (s.deps) return s.deps
  const { resolvePrincipalForAccountId, can } = await import('./authorization')
  s.deps = {
    now: () => Date.now(),
    resolveAccess: async (accountId, worldId) => {
      const principal = await resolvePrincipalForAccountId(accountId)
      const scope = { kind: 'world', worldId } as const
      return {
        member: Boolean(principal) && can(principal, 'world.read', scope),
        manager: Boolean(principal) && can(principal, 'world.session.run', scope)
      }
    }
  }
  return s.deps
}

// Test seam: replaces how access is resolved.
export function __setMapRealtimeDepsForTesting(deps: MapRealtimeDeps | null) {
  const s = bridgeState()
  s.deps = deps
  s.accessCache.clear()
}

async function currentAccess(client: MapRealtimeClient): Promise<MapRealtimeAccess> {
  const s = bridgeState()
  const deps = await realDeps()
  const key = `${client.worldId}:${client.accountId}`
  const now = deps.now()
  const hit = s.accessCache.get(key)
  if (hit && now - hit.at < ACCESS_TTL_MS) return hit.value
  // Failing to resolve is NOT proof of lost access; it is simply not delivered.
  const value = deps.resolveAccess(client.accountId!, client.worldId)
  s.accessCache.set(key, { at: now, value })
  if (s.accessCache.size > 500) s.accessCache.clear()
  return value
}

// Membership just changed for a World: forget memoized answers and re-check
// every connected stream of that World now, so a removal or demotion takes
// effect immediately rather than at the next event or sweep.
export function revalidateMapRealtimeWorld(worldId: string | number): void {
  const s = bridgeState()
  const scoped = String(worldId)
  for (const key of [...s.accessCache.keys()]) if (key.startsWith(`${scoped}:`)) s.accessCache.delete(key)
  for (const client of [...s.clients.values()]) {
    if (client.worldId === scoped && client.accountId) void reconcile(client).catch(() => {})
  }
}

function endStream(client: MapRealtimeClient, kind: 'access-lost' | 'reconnect', reason: string) {
  const s = bridgeState()
  if (!s.clients.has(client.id)) return
  s.clients.delete(client.id)
  safeNamed(client, kind, { reason })
  try { client.close?.() } catch { /* already closed */ }
}

// Brings one client's remembered role in line with what it may do now.
// Returns false when the client was ended (no longer a member).
async function reconcile(client: MapRealtimeClient): Promise<boolean> {
  const access = await currentAccess(client)
  if (!bridgeState().clients.has(client.id)) return false
  if (!access.member) {
    endStream(client, 'access-lost', 'membership')
    return false
  }
  if (access.manager !== client.manager) {
    client.manager = access.manager
    // Bare, content-free signal: the client re-reads what it may now see.
    safeSend(client, changePayload(client.worldId, 'encounters'))
  }
  return true
}

async function deliverChecked(client: MapRealtimeClient, payload: MapChangePayload, audience: MapRealtimeAudience) {
  try {
    if (!(await reconcile(client))) return
  } catch {
    // The stores could not be asked. A bare invalidation carries no content,
    // so an everyone-signal is still delivered (a missed one would leave a
    // viewer stale); anything addressed to managers is withheld because it
    // could not be revalidated.
    if (audience === 'managers') return
    if (bridgeState().clients.has(client.id)) safeSend(client, payload)
    return
  }
  if (audience === 'managers' && !client.manager) return
  if (!bridgeState().clients.has(client.id)) return
  safeSend(client, payload)
}

// Keep-alive tick for one stream: session validity, maximum age, and access.
export async function sweepMapRealtimeClient(clientId: string): Promise<boolean> {
  const s = bridgeState()
  const client = s.clients.get(clientId)
  if (!client) return false
  if (deps_now() - client.openedAt > MAP_STREAM_MAX_AGE_MS) {
    endStream(client, 'reconnect', 'max-age')
    return false
  }
  if (client.session && deps_now() - client.sessionCheckedAt >= SESSION_RECHECK_MS) {
    let verdict: 'valid' | 'revoked' | 'refresh'
    try {
      verdict = await client.session.validate()
      client.sessionErrors = 0
    } catch {
      client.sessionErrors += 1
      verdict = client.sessionErrors >= SESSION_ERRORS_BEFORE_REFRESH ? 'refresh' : 'valid'
    }
    client.sessionCheckedAt = deps_now()
    if (verdict === 'revoked') { endStream(client, 'access-lost', 'session'); return false }
    if (verdict === 'refresh') { endStream(client, 'reconnect', 'session-refresh'); return false }
  }
  if (!client.accountId) return true
  return reconcile(client)
}

function deps_now() {
  return (bridgeState().deps?.now ?? Date.now)()
}

// Own logout: end exactly the connections opened with these credentials.
export function closeMapRealtimeStreamsForSession(keys: readonly string[]): number {
  if (!keys.length) return 0
  const wanted = new Set(keys)
  let closed = 0
  for (const client of [...bridgeState().clients.values()]) {
    if (client.session?.keys.some((key) => wanted.has(key))) {
      endStream(client, 'access-lost', 'logout')
      closed += 1
    }
  }
  return closed
}

// Registers one connected client and returns the unregister closure the
// SSE route calls on disconnect (request 'close'/'aborted').
export function registerMapRealtimeClient(input: {
  worldId: string | number
  manager?: boolean
  send: (payload: MapChangePayload) => void
  accountId?: string
  sendNamed?: (eventName: string, payload: Record<string, unknown>) => void
  close?: () => void
  session?: StreamSession
}): { id: string, unregister: () => void } & (() => void) {
  const state = bridgeState()
  const id = `client-${Date.now()}-${++state.sequence}-${Math.random().toString(36).slice(2, 8)}`

  state.clients.set(id, {
    id,
    worldId: String(input.worldId ?? ''),
    manager: input.manager === true,
    send: input.send,
    accountId: input.accountId,
    openedAt: Date.now(),
    sendNamed: input.sendNamed,
    close: input.close,
    session: input.session,
    sessionCheckedAt: Date.now(),
    sessionErrors: 0
  })

  const unregister = () => { state.clients.delete(id) }
  // Callable as the old unregister closure, and also exposes `id`.
  return Object.assign(unregister, { id, unregister })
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
