// One shared character-change stream per World per browser tab.
//
// Every sheet view in the tab (the full page, each floating window) subscribes
// through this registry instead of opening its own connection. The registry
// owns the EventSource, the stream id the server hands out, the union of
// characters currently being watched, and reconnection.
//
// PROTOCOL
//   server -> `ready {streamId, bootId}`   a (re)connection is established
//   client -> POST watch {streamId, characterIds}   authorized per character
//   server -> `character {characterId, domains, rev, originId}`   invalidation
//   server -> `access-lost {characterId?}`   a watcher stopped being allowed
//   server -> `heartbeat`                    liveness (comments are invisible
//                                            to EventSource, so a real event)
//   server -> `access-lost` (no characterId) session/account ended: halt
//   server -> `reconnect`                    stream reached its max age, or its
//                                            credential needs renewing
//
// RECOVERY. After any reconnect (and after `visible`/`online`) every handler
// is told to resync -- an event published while the connection was down is
// gone for good, so the only correct recovery is a fresh authoritative read.
// A tab hidden for `hiddenGraceMs` releases its connection and reconnects (with
// a resync) when shown again.
//
// ONE STREAM PER BROWSER PROFILE. HTTP/1.1 allows 6 connections per host, and
// every tab already holds the roll and chat streams, so a character stream per
// tab starves ordinary requests with two visible tabs. When `acquireLeadership`
// is supplied (Web Locks), only the tab holding the per-World lock keeps the
// stream open; every other tab holds NO connection and instead re-reads on a
// short timer (`pollMs`, visible tabs only). Leadership passes to a waiting tab
// when the leader closes, navigates away, or stays hidden past `hiddenGraceMs`. A watchdog reopens a connection that goes silent (a half-open socket never
// raises `error`), and a CLOSED EventSource (the browser gives up after a
// non-200 reconnect, e.g. a 401/403 once access was removed) is reopened with
// backoff so the next resync can observe the failure and clear the view.

export type LiveSyncEventSource = {
  addEventListener: (type: string, listener: (event: { data?: string }) => void) => void
  removeEventListener: (type: string, listener: (event: { data?: string }) => void) => void
  close: () => void
  readyState?: number
}

export type CharacterChangeEvent = {
  characterId: string
  domains: string[]
  rev: number
  bootId?: string
  originId: string | null
}

export type LiveSyncHandlers = {
  onChange: (event: CharacterChangeEvent) => void
  // reason: 'connected' (first connect; `changedAgoMs` says how recently the
  // server last saw this character change, null = never since boot),
  // otherwise a recovery reason after a gap.
  onResync: (reason: 'reconnect' | 'visible' | 'online' | 'server-restart', ) => void
  onConnected?: (info: { changedAgoMs: number | null }) => void
  onAccessLost: () => void
}

export type LiveSyncDeps = {
  openSource: (worldId: string) => LiveSyncEventSource
  postWatch: (worldId: string, streamId: string, characterIds: string[]) => Promise<{
    accepted: string[]
    changedAgoMs?: Record<string, number | null>
  }>
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  addWindowListener?: (type: 'online' | 'visibilitychange', fn: () => void) => () => void
  isVisible?: () => boolean
  watchdogMs?: number
  // A tab that has been hidden this long releases its connection (a browser
  // allows only 6 HTTP/1.1 connections per host; every tab already holds the
  // roll and chat streams). Becoming visible again reconnects and resyncs.
  hiddenGraceMs?: number
  // Queue for the per-World leadership lock. `onGranted` runs when this tab
  // becomes the one that may hold the stream; the returned function gives the
  // lock up (or cancels the wait). Absent => every tab streams (no coordination).
  acquireLeadership?: (worldId: string, onGranted: () => void) => () => void
  // How often a non-leader tab re-reads while visible.
  pollMs?: number
}

type Entry = {
  worldId: string
  source: LiveSyncEventSource | null
  streamId: string | null
  bootId: string | null
  everConnected: boolean
  listeners: Map<string, Set<LiveSyncHandlers>>
  watchdog: unknown
  reopenTimer: unknown
  reopenAttempts: number
  watchedKey: string
  // The server ended this stream because the SESSION (or account) lost access.
  // Nothing is reopened until the registry is released or the entry re-created.
  halted: boolean
  releaseLeadership: (() => void) | null
  leader: boolean
  pollTimer: unknown
  detach: Array<() => void>
}

const MAX_REOPEN_ATTEMPTS = 3

export function createLiveSyncRegistry(deps: LiveSyncDeps) {
  const entries = new Map<string, Entry>()
  const st = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const ct = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  const watchdogMs = deps.watchdogMs ?? 70_000
  const hiddenGraceMs = deps.hiddenGraceMs ?? 20_000
  const pollMs = deps.pollMs ?? 5_000
  let hiddenTimer: unknown = null
  let windowDetach: Array<() => void> = []

  function handlersFor(entry: Entry, characterId?: string): LiveSyncHandlers[] {
    if (characterId !== undefined) return [...(entry.listeners.get(characterId) ?? [])]
    return [...entry.listeners.values()].flatMap((set) => [...set])
  }

  function characterIds(entry: Entry): string[] {
    return [...entry.listeners.keys()].sort()
  }

  function armWatchdog(entry: Entry) {
    if (entry.watchdog !== null) ct(entry.watchdog)
    entry.watchdog = st(() => {
      // Silence for longer than any heartbeat interval: the socket is dead.
      reopen(entry, 0)
    }, watchdogMs)
  }

  async function syncWatch(entry: Entry, force = false) {
    if (!entry.streamId) return
    const ids = characterIds(entry)
    const key = `${entry.streamId}:${ids.join(',')}`
    if (!force && key === entry.watchedKey) return
    entry.watchedKey = key
    try {
      const response = await deps.postWatch(entry.worldId, entry.streamId, ids)
      return response
    } catch {
      // A failed watch leaves the key unset so the next change retries it;
      // the resync that follows a reconnect repairs the data either way.
      entry.watchedKey = ''
      return undefined
    }
  }

  function onReady(entry: Entry, payload: { streamId?: string; bootId?: string }) {
    const restarted = entry.bootId !== null && payload.bootId !== undefined && payload.bootId !== entry.bootId
    const wasConnected = entry.everConnected
    entry.streamId = payload.streamId ?? null
    entry.bootId = payload.bootId ?? entry.bootId
    entry.reopenAttempts = 0
    armWatchdog(entry)

    void (async () => {
      const response = await syncWatch(entry, true)
      if (!entry.source) return
      if (!wasConnected) {
        entry.everConnected = true
        for (const [id, set] of entry.listeners) {
          const changedAgoMs = response?.changedAgoMs?.[id] ?? null
          for (const handler of set) handler.onConnected?.({ changedAgoMs })
        }
        return
      }
      for (const handler of handlersFor(entry)) handler.onResync(restarted ? 'server-restart' : 'reconnect')
    })()
  }

  function attach(entry: Entry, source: LiveSyncEventSource) {
    const parse = (event: { data?: string }) => {
      try { return JSON.parse(event.data ?? 'null') } catch { return null }
    }
    const listeners: Array<[string, (event: { data?: string }) => void]> = [
      ['ready', (event) => { const p = parse(event); if (p) onReady(entry, p) }],
      ['heartbeat', () => armWatchdog(entry)],
      ['character', (event) => {
        armWatchdog(entry)
        const p = parse(event) as CharacterChangeEvent | null
        if (!p || typeof p.characterId !== 'string') return
        for (const handler of handlersFor(entry, String(p.characterId))) handler.onChange(p)
      }],
      ['access-lost', (event) => {
        const p = parse(event)
        const id = p?.characterId !== undefined ? String(p.characterId) : undefined
        for (const handler of handlersFor(entry, id)) handler.onAccessLost()
        if (id === undefined) {
          // Session/account scope: the connection is over for good. Do not
          // spin reconnecting with credentials the server just rejected.
          entry.halted = true
          closeSource(entry)
          if (entry.reopenTimer !== null) ct(entry.reopenTimer)
          entry.reopenTimer = null
        }
      }],
      ['reconnect', () => reopen(entry, 0)],
      ['error', () => {
        // The browser retries on its own while the source is CONNECTING. If it
        // gave up (CLOSED) we must reopen ourselves.
        if (source.readyState !== 2) return
        entry.reopenAttempts += 1
        if (entry.reopenAttempts > MAX_REOPEN_ATTEMPTS) {
          // Repeated refusals (typically 401/403 after the session ended).
          // Stop retrying; let each view's authoritative read classify the
          // failure (access lost vs. network down). A visible/online event
          // tries a fresh connection again.
          closeSource(entry)
          entry.reopenAttempts = 0
          for (const handler of handlersFor(entry)) handler.onResync('reconnect')
          return
        }
        reopen(entry, Math.min(30_000, 1000 * 2 ** (entry.reopenAttempts - 1)))
      }]
    ]
    for (const [type, fn] of listeners) source.addEventListener(type, fn)
    entry.detach = [() => { for (const [type, fn] of listeners) source.removeEventListener(type, fn) }]
  }

  function open(entry: Entry) {
    const source = deps.openSource(entry.worldId)
    entry.source = source
    attach(entry, source)
    armWatchdog(entry)
  }

  function closeSource(entry: Entry) {
    for (const fn of entry.detach) fn()
    entry.detach = []
    try {
      entry.source?.close()
    } catch {
      // Already closed: nothing to release.
    }
    entry.source = null
    entry.streamId = null
    entry.watchedKey = ''
    if (entry.watchdog !== null) ct(entry.watchdog)
    entry.watchdog = null
  }

  function reopen(entry: Entry, delayMs: number) {
    if (!entries.has(entry.worldId)) return
    closeSource(entry)
    if (entry.reopenTimer !== null) ct(entry.reopenTimer)
    entry.reopenTimer = st(() => {
      entry.reopenTimer = null
      if (!entries.has(entry.worldId)) return
      open(entry)
      // A fresh connection delivers `ready` -> watch -> resync for everyone.
    }, delayMs)
  }

  function stopPolling(entry: Entry) {
    if (entry.pollTimer !== null) ct(entry.pollTimer)
    entry.pollTimer = null
  }

  // A non-leader tab holds no connection; it re-reads while it is visible.
  function startPolling(entry: Entry) {
    if (entry.pollTimer !== null) return
    const tick = () => {
      entry.pollTimer = null
      if (!entries.has(entry.worldId) || entry.leader || !entry.releaseLeadership) return
      if (deps.isVisible ? deps.isVisible() : true) {
        for (const handler of handlersFor(entry)) handler.onResync('reconnect')
      }
      entry.pollTimer = st(tick, pollMs)
    }
    entry.pollTimer = st(tick, pollMs)
  }

  // Open the stream directly, or queue for leadership and poll until granted.
  function startEntry(entry: Entry) {
    if (!deps.acquireLeadership) { open(entry); return }
    if (entry.releaseLeadership) return
    entry.releaseLeadership = deps.acquireLeadership(entry.worldId, () => {
      entry.leader = true
      stopPolling(entry)
      if (entries.has(entry.worldId) && !entry.source && !entry.halted) open(entry)
    })
    if (!entry.leader) startPolling(entry)
  }

  function giveUpLeadership(entry: Entry) {
    const release = entry.releaseLeadership
    entry.releaseLeadership = null
    entry.leader = false
    stopPolling(entry)
    release?.()
  }

  function resyncAll(reason: 'visible' | 'online') {
    for (const entry of entries.values()) {
      for (const handler of handlersFor(entry)) handler.onResync(reason)
      // A reopened/idle connection may be dead; make sure one is open.
      if (!entry.source && entry.reopenTimer === null && !entry.halted) startEntry(entry)
    }
  }

  function ensureWindowListeners() {
    if (windowDetach.length || !deps.addWindowListener) return
    windowDetach = [
      deps.addWindowListener('online', () => resyncAll('online')),
      deps.addWindowListener('visibilitychange', () => {
        if (deps.isVisible ? deps.isVisible() : true) {
          if (hiddenTimer !== null) ct(hiddenTimer)
          hiddenTimer = null
          resyncAll('visible')
          return
        }
        // Hidden: keep the connection through a quick tab switch, release it if
        // the tab stays in the background. Nothing is lost: the return resyncs.
        if (hiddenTimer !== null) ct(hiddenTimer)
        hiddenTimer = st(() => {
          hiddenTimer = null
          for (const entry of entries.values()) {
            closeSource(entry)
            giveUpLeadership(entry)
            if (entry.reopenTimer !== null) ct(entry.reopenTimer)
            entry.reopenTimer = null
          }
        }, hiddenGraceMs)
      })
    ]
  }

  function releaseWindowListeners() {
    if (hiddenTimer !== null) ct(hiddenTimer)
    hiddenTimer = null
    for (const fn of windowDetach) fn()
    windowDetach = []
  }

  function dispose(entry: Entry) {
    closeSource(entry)
    giveUpLeadership(entry)
    if (entry.reopenTimer !== null) ct(entry.reopenTimer)
    entry.reopenTimer = null
    entries.delete(entry.worldId)
    if (!entries.size) releaseWindowListeners()
  }

  return {
    subscribe(worldId: string, characterId: string, handlers: LiveSyncHandlers): () => void {
      const wid = String(worldId)
      const cid = String(characterId)
      let entry = entries.get(wid)
      if (!entry) {
        entry = {
          worldId: wid, source: null, streamId: null, bootId: null, everConnected: false,
          listeners: new Map(), watchdog: null, reopenTimer: null, reopenAttempts: 0, watchedKey: '', halted: false, releaseLeadership: null, leader: false, pollTimer: null, detach: []
        }
        entries.set(wid, entry)
        ensureWindowListeners()
        startEntry(entry)
      }
      const set = entry.listeners.get(cid) ?? new Set<LiveSyncHandlers>()
      set.add(handlers)
      entry.listeners.set(cid, set)
      void syncWatch(entry).then((response) => {
        // A view that joins an already-connected stream is "connected" now.
        if (response && entry!.everConnected) handlers.onConnected?.({ changedAgoMs: response.changedAgoMs?.[cid] ?? null })
      })

      let done = false
      return () => {
        if (done) return
        done = true
        const current = entries.get(wid)
        if (!current) return
        const s = current.listeners.get(cid)
        s?.delete(handlers)
        if (s && s.size === 0) current.listeners.delete(cid)
        if (current.listeners.size === 0) {
          dispose(current)
        } else {
          void syncWatch(current)
        }
      }
    },
    // Release everything (logout / account switch).
    closeAll() {
      for (const entry of [...entries.values()]) dispose(entry)
    },
    openCount: () => entries.size,
    watchedIds: (worldId: string) => {
      const entry = entries.get(String(worldId))
      return entry ? characterIds(entry) : []
    }
  }
}

export type LiveSyncRegistry = ReturnType<typeof createLiveSyncRegistry>
