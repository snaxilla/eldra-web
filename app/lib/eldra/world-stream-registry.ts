// One EventSource per World per browser tab, shared by everything that listens to
// the World stream (the World Map page's live updates, and the workspace-level
// "Bring Players" handler). The first listener opens the connection, the last one
// closes it; a listener that joins an already-open connection is told to catch up
// once, exactly as a fresh connection's own `open` would have told it. This is the
// same transport and the same endpoint as before -- only its ownership is shared,
// so a map page never opens a duplicate stream next to the workspace's.
import type { MapActivation, MapVisibilityStreamEvent } from '../../composables/useWorldMapVisibilityStream'

type Listener = (event: MapVisibilityStreamEvent) => void
type Entry = { source: EventSource, listeners: Set<Listener>, opened: boolean, onVisibility: () => void }

const BROADCAST_SCOPES = new Set(['map', 'layer-objects', 'pins', 'pin-settings', 'layer-stack', 'tokens', 'area-templates', 'encounters'])
const entries = new Map<string, Entry>()

export type WorldStreamDeps = { createSource: (url: string) => EventSource, isVisible: () => boolean, onVisible: (handler: () => void) => () => void }

let deps: WorldStreamDeps = {
  createSource: (url) => new EventSource(url),
  isVisible: () => document.visibilityState === 'visible',
  onVisible: (handler) => {
    document.addEventListener('visibilitychange', handler)
    return () => document.removeEventListener('visibilitychange', handler)
  }
}

export function __setWorldStreamDepsForTesting(next: Partial<WorldStreamDeps> | null) {
  for (const key of [...entries.keys()]) closeEntry(key)
  deps = next
    ? { ...deps, ...next }
    : {
        createSource: (url) => new EventSource(url),
        isVisible: () => document.visibilityState === 'visible',
        onVisible: (handler) => {
          document.addEventListener('visibilitychange', handler)
          return () => document.removeEventListener('visibilitychange', handler)
        }
      }
}

const stopVisibility = new Map<string, () => void>()

function emit(entry: Entry, event: MapVisibilityStreamEvent) {
  for (const listener of [...entry.listeners]) {
    try { listener(event) } catch { /* one listener's failure never starves the others */ }
  }
}

function closeEntry(worldId: string) {
  const entry = entries.get(worldId)
  if (!entry) return
  entry.source.close()
  stopVisibility.get(worldId)?.()
  stopVisibility.delete(worldId)
  entries.delete(worldId)
}

function openEntry(worldId: string): Entry {
  const source = deps.createSource(`/api/worlds/${worldId}/maps/stream`)
  const entry: Entry = { source, listeners: new Set(), opened: false, onVisibility: () => { if (deps.isVisible()) emit(entry, { reason: 'catch-up' }) } }
  source.addEventListener('map-visibility', (event) => {
    try {
      const scope = JSON.parse((event as MessageEvent).data)?.scope
      if (BROADCAST_SCOPES.has(scope)) emit(entry, { reason: 'broadcast', scope })
    } catch { /* the next well-formed event or catch-up recovers */ }
  })
  source.addEventListener('map-activation', (event) => {
    try {
      const payload = JSON.parse((event as MessageEvent).data)
      if (payload && typeof payload.id === 'string' && typeof payload.mapKey === 'string') {
        emit(entry, { reason: 'activation', activation: payload as MapActivation })
      }
    } catch { /* a malformed activation is simply ignored */ }
  })
  source.addEventListener('access-lost', () => {
    // EventSource would otherwise reconnect and be refused again.
    emit(entry, { reason: 'access-lost' })
    closeEntry(worldId)
  })
  // First connect AND every automatic reconnect.
  source.addEventListener('open', () => { entry.opened = true; emit(entry, { reason: 'catch-up' }) })
  stopVisibility.set(worldId, deps.onVisible(entry.onVisibility))
  entries.set(worldId, entry)
  return entry
}

// Returns the unsubscribe function. Safe to call twice.
export function subscribeToWorldStream(worldId: string, listener: Listener): () => void {
  let entry = entries.get(worldId)
  const joined = Boolean(entry)
  if (!entry) entry = openEntry(worldId)
  entry.listeners.add(listener)
  // Joining a connection that is already open: the new listener missed the `open`.
  if (joined && entry.opened) queueMicrotask(() => { if (entry.listeners.has(listener)) listener({ reason: 'catch-up' }) })
  return () => {
    const current = entries.get(worldId)
    if (!current) return
    current.listeners.delete(listener)
    if (current.listeners.size === 0) closeEntry(worldId)
  }
}

export function worldStreamListenerCount(worldId: string): number {
  return entries.get(worldId)?.listeners.size ?? 0
}
