// Character sync bridge -- live "this character changed" invalidations.
//
// SAME SHAPE AS the roll and inventory-transfer bridges (an in-process Map of
// connected SSE clients on globalThis, register-returns-unregister, a send()
// that can never break delivery to the other clients), with two deliberate
// differences driven by the privacy rules for character data:
//
//  1. ONE STREAM PER WORLD PER BROWSER TAB, but delivery is per CHARACTER and
//     only to streams that explicitly WATCHED that character. Watching is a
//     separate authenticated call (watch route) that runs the normal
//     character read check; a stream that never watched a character, or
//     watched it without being allowed to read it, never learns anything
//     about it -- not a change, not a revision, not even that it exists.
//
//  2. EVERY DELIVERY IS REVALIDATED. Subscription-time checks go stale
//     (ownership moved, a membership was removed, a character was made
//     private). Before each event is sent the recipient's Principal is
//     rebuilt from the stores (resolvePrincipalForAccountId -- no cookie
//     replay) and the character's current visibility record is re-read. A
//     watcher that no longer passes receives a single `access-lost` event for
//     that character (it legitimately held access a moment ago, so this
//     reveals nothing new) and is dropped from that watch. A periodic sweep
//     (the keep-alive tick) repeats the check for watchers that saw no event,
//     and a stream older than MAX_STREAM_AGE_MS is closed so the browser's
//     EventSource reconnects through the full authentication middleware --
//     the only way a revoked/expired SESSION (as opposed to a revoked
//     membership) can end a stream, because session tokens are deliberately
//     not re-resolved from inside a response that has already been sent.
//
// PAYLOAD IS A HINT, NEVER DATA. `{ characterId, domains, rev, bootId,
// originId, emittedAt }`: no sheet values, no names, no amounts. The receiver
// re-reads through the ordinary authorized read routes, which is what makes
// "reads after notification return committed data" a property of those
// routes rather than of this module.
//
// SINGLE INSTANCE. The client Map lives in this process's memory, exactly
// like the roll/inventory/chat/map bridges: an event published by instance A
// is invisible to a stream held by instance B. Eldra deploys as one
// container; running more requires replacing the transport (not this
// module's contract). `bootId` lets a client notice a restarted server and
// resync everything.

import { randomBytes } from 'node:crypto'
import type { Principal } from './authorization'
import { mayReadRecord } from './record-visibility'
import type { CharacterChangeDomain } from './character-change-scope'
import type { StreamSession } from './stream-session'

export const MAX_STREAM_AGE_MS = 10 * 60 * 1000
export const MAX_WATCHED_PER_STREAM = 200
const PRINCIPAL_TTL_MS = 1000
const VISIBILITY_TTL_MS = 1000
// How stale a session verdict may be when an event is about to be delivered.
// Together with the stream's own sweep this bounds how long a revoked session
// keeps receiving anything.
export const SESSION_RECHECK_MS = 10_000
const SESSION_ERRORS_BEFORE_REFRESH = 3

type VisibilityRecord = { worldId: string; visibility: unknown; ownerAccountId: string | null; entityType: string } | null

export type CharacterSyncDeps = {
  resolvePrincipal: (accountId: string) => Promise<Principal | null>
  loadVisibility: (worldId: string, characterId: string) => Promise<VisibilityRecord>
  now: () => number
}

type SyncClient = {
  streamId: string
  worldId: string
  accountId: string
  openedAt: number
  watched: Set<string>
  session: StreamSession | null
  sessionCheckedAt: number
  sessionPending: Promise<boolean> | null
  sessionErrors: number
  send: (eventName: string, payload: unknown) => void
  close: () => void
}

type BridgeState = {
  clients: Map<string, SyncClient>
  sequence: number
  bootId: string
  deps: CharacterSyncDeps | null
  principalCache: Map<string, { at: number; value: Promise<Principal | null> }>
  lastChange: Map<string, number>
  visibilityCache: Map<string, { at: number; value: Promise<VisibilityRecord> }>
}

const GLOBAL_KEY = '__eldraCharacterSyncLocalEventBus'

function state(): BridgeState {
  const g = globalThis as unknown as Record<string, BridgeState | undefined>
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = {
      clients: new Map(),
      sequence: 0,
      bootId: randomBytes(6).toString('hex'),
      deps: null,
      principalCache: new Map(),
      lastChange: new Map(),
      visibilityCache: new Map()
    } satisfies BridgeState
  }
  return g[GLOBAL_KEY] as BridgeState
}

export function __setCharacterSyncDepsForTesting(deps: CharacterSyncDeps | null) {
  const s = state()
  s.deps = deps
  s.principalCache.clear()
  s.visibilityCache.clear()
}

export function __resetCharacterSyncBridgeForTesting() {
  const s = state()
  s.clients.clear()
  s.sequence = 0
  s.lastChange.clear()
  s.deps = null
  s.principalCache.clear()
  s.visibilityCache.clear()
}

async function realDeps(): Promise<CharacterSyncDeps> {
  const s = state()
  if (s.deps) return s.deps
  const [{ resolvePrincipalForAccountId }, { fetchCharacterVisibilityRecord }] = await Promise.all([
    import('./authorization'),
    import('./character-assembly')
  ])
  s.deps = {
    resolvePrincipal: resolvePrincipalForAccountId,
    loadVisibility: fetchCharacterVisibilityRecord,
    now: () => Date.now()
  }
  return s.deps
}

async function freshPrincipal(accountId: string): Promise<Principal | null> {
  const s = state()
  const deps = await realDeps()
  const now = deps.now()
  const hit = s.principalCache.get(accountId)
  if (hit && now - hit.at < PRINCIPAL_TTL_MS) return hit.value
  const value = deps.resolvePrincipal(accountId).catch(() => null)
  s.principalCache.set(accountId, { at: now, value })
  return value
}

async function freshVisibility(worldId: string, characterId: string): Promise<VisibilityRecord> {
  const s = state()
  const deps = await realDeps()
  const now = deps.now()
  const key = `${worldId}:${characterId}`
  const hit = s.visibilityCache.get(key)
  if (hit && now - hit.at < VISIBILITY_TTL_MS) return hit.value
  const value = deps.loadVisibility(worldId, characterId).catch(() => null)
  s.visibilityCache.set(key, { at: now, value })
  // The caches only need to absorb a burst; never let them grow unbounded.
  if (s.visibilityCache.size > 500) s.visibilityCache.clear()
  if (s.principalCache.size > 500) s.principalCache.clear()
  return value
}

// May this Account read this character RIGHT NOW? Same predicate the
// character read routes use (requireCharacterReadById): world.read plus
// record visibility/ownership.
export async function accountMayReadCharacter(
  accountId: string,
  worldId: string,
  characterId: string
): Promise<boolean> {
  const principal = await freshPrincipal(accountId)
  if (!principal) return false
  const record = await freshVisibility(worldId, characterId)
  if (!record || String(record.worldId) !== String(worldId)) return false
  return mayReadRecord(principal, record)
}

export function registerCharacterSyncClient(input: {
  worldId: string | number
  accountId: string
  send: (eventName: string, payload: unknown) => void
  close: () => void
  session?: StreamSession
}): { streamId: string; bootId: string; unregister: () => void } {
  const s = state()
  const streamId = randomBytes(16).toString('hex')
  s.clients.set(streamId, {
    streamId,
    worldId: String(input.worldId ?? ''),
    accountId: input.accountId,
    openedAt: Date.now(),
    watched: new Set(),
    session: input.session ?? null,
    sessionCheckedAt: Date.now(),
    sessionPending: null,
    sessionErrors: 0,
    send: input.send,
    close: input.close
  })
  return { streamId, bootId: s.bootId, unregister: () => { s.clients.delete(streamId) } }
}

// Replaces the watched set of ONE stream. The caller (watch route) has
// already authenticated the request; this re-checks that the stream belongs
// to that same Account and World (a streamId is a 128-bit random secret, but
// a leaked id must still not let a different Account steer someone else's
// stream) and runs the read check per character.
export async function setWatchedCharacters(input: {
  streamId: string
  accountId: string
  worldId: string
  characterIds: readonly string[]
}): Promise<{ ok: true; accepted: string[]; changedAgoMs: Record<string, number | null> } | { ok: false; reason: 'unknown-stream' | 'too-many' }> {
  const client = state().clients.get(input.streamId)
  if (!client || client.accountId !== input.accountId || client.worldId !== String(input.worldId)) {
    return { ok: false, reason: 'unknown-stream' }
  }
  const unique = [...new Set(input.characterIds.map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (unique.length > MAX_WATCHED_PER_STREAM) return { ok: false, reason: 'too-many' }

  const verdicts = await Promise.all(
    unique.map(async (id) => [id, await accountMayReadCharacter(client.accountId, client.worldId, id)] as const)
  )
  // The stream may have closed while we awaited.
  if (!state().clients.has(client.streamId)) return { ok: false, reason: 'unknown-stream' }

  const accepted = verdicts.filter(([, allowed]) => allowed).map(([id]) => id)
  client.watched = new Set(accepted)

  // How long ago (server clock, a duration -- no cross-machine clock needed)
  // each accepted character last changed. A view that loaded its data before
  // that moment missed a change while the stream was connecting.
  const now = Date.now()
  const changedAgoMs: Record<string, number | null> = {}
  for (const id of accepted) {
    const at = state().lastChange.get(id)
    changedAgoMs[id] = at === undefined ? null : now - at
  }
  return { ok: true, accepted, changedAgoMs }
}

function safeSend(client: SyncClient, eventName: string, payload: unknown) {
  try {
    client.send(eventName, payload)
  } catch {
    // One dead connection must never break delivery to the others.
  }
}

// Re-validates the SESSION this stream authenticated with (not just the
// account's permissions). Returns false once the stream has been ended.
// Concurrent callers share one in-flight check.
async function sessionStillValid(client: SyncClient, force = false): Promise<boolean> {
  if (!client.session) return true
  if (!force && Date.now() - client.sessionCheckedAt < SESSION_RECHECK_MS) return true
  if (client.sessionPending) return client.sessionPending

  const session = client.session
  client.sessionPending = (async () => {
    let verdict: 'valid' | 'revoked' | 'refresh'
    try {
      verdict = await session.validate()
      client.sessionErrors = 0
    } catch {
      // Store hiccup: keep going for a few checks, never forever.
      client.sessionErrors += 1
      verdict = client.sessionErrors >= SESSION_ERRORS_BEFORE_REFRESH ? 'refresh' : 'valid'
    }
    client.sessionCheckedAt = Date.now()
    if (verdict === 'valid') return true
    endStream(client, verdict)
    return false
  })().finally(() => { client.sessionPending = null })
  return client.sessionPending
}

function endStream(client: SyncClient, verdict: 'revoked' | 'refresh' | 'logout') {
  const s = state()
  if (!s.clients.has(client.streamId)) return
  if (verdict === 'refresh') {
    // The credential needs renewing: let the browser reconnect through the
    // normal authentication path (it refreshes, or is refused with a 401).
    safeSend(client, 'reconnect', { reason: 'session-refresh' })
  } else {
    // No scope=character: every view on this stream loses access.
    safeSend(client, 'access-lost', { scope: 'session', reason: verdict })
  }
  s.clients.delete(client.streamId)
  client.watched.clear()
  client.close()
}

// Own logout from another tab/device: end exactly the connections that
// authenticated with a credential the logout request presented.
export function closeCharacterSyncStreamsForSession(keys: readonly string[]): number {
  if (!keys.length) return 0
  const wanted = new Set(keys)
  let closed = 0
  for (const client of [...state().clients.values()]) {
    if (client.session?.keys.some((key) => wanted.has(key))) {
      endStream(client, 'logout')
      closed += 1
    }
  }
  return closed
}

async function deliver(
  client: SyncClient,
  change: { characterId: string; domains: CharacterChangeDomain[]; originId: string | null },
  rev: number,
  bootId: string
) {
  if (!(await sessionStillValid(client))) return
  const allowed = await accountMayReadCharacter(client.accountId, client.worldId, change.characterId)
  // Re-check membership: the stream may have been unregistered, or the watch
  // replaced, while access was being revalidated.
  if (!state().clients.has(client.streamId) || !client.watched.has(change.characterId)) return

  if (!allowed) {
    client.watched.delete(change.characterId)
    safeSend(client, 'access-lost', { characterId: change.characterId, rev, bootId })
    return
  }

  safeSend(client, 'character', {
    type: 'character-changed',
    characterId: change.characterId,
    domains: change.domains,
    rev,
    bootId,
    originId: change.originId,
    emittedAt: new Date().toISOString()
  })
}

export async function publishCharacterChange(change: {
  characterId: string
  domains: CharacterChangeDomain[]
  originId: string | null
}): Promise<void> {
  const s = state()
  const characterId = String(change.characterId)
  const rev = ++s.sequence
  s.lastChange.set(characterId, Date.now())
  if (s.lastChange.size > 2000) s.lastChange.delete(s.lastChange.keys().next().value as string)
  const targets = [...s.clients.values()].filter((client) => client.watched.has(characterId))

  // The visibility/principal memos exist to absorb a BURST of deliveries for
  // one publish, never to serve a pre-change answer to the delivery that
  // follows an access change. Drop this character's memo on every publish
  // (one extra read per world per change), and everything account-level when
  // the change itself is about access -- otherwise a former owner could still
  // be handed one more event from a memo taken a few ms before the change.
  for (const client of targets) s.visibilityCache.delete(`${client.worldId}:${characterId}`)
  if (change.domains.includes('access') || change.domains.includes('deleted')) s.principalCache.clear()
  await Promise.all(targets.map((client) => deliver(client, { ...change, characterId }, rev, s.bootId).catch(() => {})))
}

// Keep-alive tick: revalidates every watched character of one stream and
// closes it when it is too old. Returns false when the stream was closed.
export async function sweepCharacterSyncClient(streamId: string): Promise<boolean> {
  const client = state().clients.get(streamId)
  if (!client) return false

  if (Date.now() - client.openedAt > MAX_STREAM_AGE_MS) {
    safeSend(client, 'reconnect', { reason: 'max-age' })
    client.close()
    return false
  }

  if (!(await sessionStillValid(client, true))) return false

  const principal = await freshPrincipal(client.accountId)
  if (!principal) {
    safeSend(client, 'access-lost', { scope: 'account' })
    client.close()
    return false
  }

  for (const characterId of [...client.watched]) {
    const allowed = await accountMayReadCharacter(client.accountId, client.worldId, characterId)
    if (!allowed && client.watched.delete(characterId)) {
      safeSend(client, 'access-lost', { characterId })
    }
  }
  return state().clients.has(streamId)
}

export function characterSyncBridgeStatus() {
  const s = state()
  return {
    transport: 'eldra-local-sse',
    clients: s.clients.size,
    watched: [...s.clients.values()].reduce((sum, c) => sum + c.watched.size, 0),
    bootId: s.bootId
  }
}
