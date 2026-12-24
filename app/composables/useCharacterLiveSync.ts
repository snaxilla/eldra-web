// useCharacterLiveSync -- binds one sheet view to the shared per-World
// character-change stream (app/lib/characters/live-sync-registry.ts).
//
// ONE connection per World per browser profile (Web Locks leader) no matter how many views exist (the full
// page plus every floating window); each view adds only a handler. The view
// owns a RefreshCoordinator (app/lib/characters/live-sync.ts) and decides
// what "refresh" means; this composable only translates stream signals into
// coordinator calls and tears everything down on unmount.
//
// Own-write echo: every mutation a view makes carries this view's random
// `originId` (header x-eldra-sync-origin); the server copies it into the
// resulting event, and the view skips events carrying its own id -- the
// mutation response already applied that change, so applying the echo would
// be a second application. Another view in the SAME tab has a different id,
// so it still refreshes.
import { getCurrentInstance, onBeforeUnmount, onMounted, watch, type ComponentInternalInstance, type Ref } from 'vue'
import type { RefreshCoordinator } from '~/lib/characters/live-sync'
import { createLiveSyncRegistry, type LiveSyncRegistry } from '~/lib/characters/live-sync-registry'

let registry: LiveSyncRegistry | null = null

function getRegistry(): LiveSyncRegistry {
  if (!registry) {
    registry = createLiveSyncRegistry({
      openSource: (worldId) => new EventSource(`/api/worlds/${worldId}/characters/stream`),
      postWatch: (worldId, streamId, characterIds) =>
        $fetch(`/api/worlds/${worldId}/characters/stream/watch`, { method: 'POST', body: { streamId, characterIds } }),
      addWindowListener: (type, fn) => {
        const target: EventTarget = type === 'online' ? window : document
        target.addEventListener(type, fn)
        return () => target.removeEventListener(type, fn)
      },
      isVisible: () => document.visibilityState === 'visible',
      // One character stream per browser profile and World: the tab holding this
      // lock streams, every other tab polls (see live-sync-registry.ts). Web
      // Locks needs a secure context; without it every tab streams as before.
      acquireLeadership: typeof navigator !== 'undefined' && navigator.locks
        ? (worldId, onGranted) => {
            const abort = new AbortController()
            let release: (() => void) | null = null
            let released = false
            navigator.locks.request(`eldra-character-stream:${worldId}`, { signal: abort.signal }, () => new Promise<void>((resolve) => {
              if (released) { resolve(); return }
              release = resolve
              onGranted()
            })).catch(() => { /* aborted while waiting: nothing held */ })
            return () => { released = true; abort.abort(); release?.() }
          }
        : undefined
    })
  }
  return registry
}

// Logout / account switch: drop every connection and watch immediately.
export function closeCharacterLiveSync() {
  registry?.closeAll()
  registry = null
}

// Diagnostics for tests: how many World connections this tab holds.
export function characterLiveSyncOpenCount(): number {
  return registry?.openCount() ?? 0
}

export function newSyncOriginId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function useCharacterLiveSync(
  worldId: Ref<string>,
  characterId: Ref<string>,
  options: {
    originId: string
    coordinator: RefreshCoordinator
    // Epoch ms the data currently on screen was read at; lets the first
    // connection decide whether a change slipped in while it was opening.
    dataReadAt: () => number
    onAccessLost: () => void
    onConditionsChanged?: () => void
    // The component instance to attach lifecycle hooks to. REQUIRED when this
    // is called after an `await` in an async composable (useCharacterSheet is
    // one): Vue's lifecycle APIs only see the current instance synchronously,
    // so a call made after the first await silently registers nothing -- no
    // subscription, no cleanup. Capture `getCurrentInstance()` before the
    // await and pass it here.
    instance?: ComponentInternalInstance | null
  }
) {
  const instance = options.instance ?? getCurrentInstance()
  let unsubscribe: (() => void) | null = null

  function subscribe() {
    unsubscribe?.()
    unsubscribe = null
    if (!worldId.value || !characterId.value) return

    unsubscribe = getRegistry().subscribe(worldId.value, characterId.value, {
      onChange(event) {
        if (event.originId && event.originId === options.originId) return
        options.coordinator.requestRefresh()
        if (event.domains?.includes('conditions')) options.onConditionsChanged?.()
      },
      onConnected({ changedAgoMs }) {
        if (changedAgoMs === null) return
        // The server last saw this character change `changedAgoMs` ago; if
        // that is after our data was read, we missed it while connecting.
        if (changedAgoMs <= Date.now() - options.dataReadAt() + 250) options.coordinator.requestRefreshNow()
      },
      onResync() {
        options.coordinator.requestRefreshNow()
        options.onConditionsChanged?.()
      },
      onAccessLost() {
        options.onAccessLost()
      }
    })
  }

  let stopWatch: (() => void) | null = null
  onMounted(() => {
    subscribe()
    // Created here (not at setup time) so it is stopped explicitly below even
    // when it was created outside any component's synchronous setup.
    stopWatch = watch([worldId, characterId], subscribe)
  }, instance)
  onBeforeUnmount(() => {
    stopWatch?.()
    stopWatch = null
    unsubscribe?.()
    unsubscribe = null
    options.coordinator.dispose()
  }, instance)
}
