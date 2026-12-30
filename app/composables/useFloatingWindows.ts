// useFloatingWindows -- the small registry behind the floating windows laid
// over the World Map (enemy stat blocks, character sheets). It holds only
// WHICH windows are open, where they are and whether they are minimized. A
// window's content is fetched and held by the window itself, so closing a
// window (or the host closing them all on logout) drops that content.
//
// Order in `windows` is z-order: the last entry is on top.
import {
  clampFoldedWindowRect,
  clampWindowRect,
  defaultWindowRect,
  parseStoredPlacement,
  placementStorageKey,
  windowIdentity,
  MINIMIZED_WINDOW_HEIGHT,
  type ViewportSize,
  type WindowRect
} from '~/lib/eldra/floating-window'

export type FloatingWindowKind = 'enemy-statblock' | 'character-sheet' | 'encounter-roster'

export type FloatingWindowEntry = {
  id: string
  kind: FloatingWindowKind
  // What it shows (for example the map and token). Identifiers only.
  subject: Record<string, string>
  title: string
  rect: WindowRect
  minimized: boolean
}

export type OpenFloatingWindow = Pick<FloatingWindowEntry, 'kind' | 'subject' | 'title'> & {
  // The thing the window is about, used for identity: opening it twice raises
  // the existing window.
  key: string
  size?: { width: number, height: number }
}

function viewportSize(): ViewportSize {
  return import.meta.client ? { width: window.innerWidth, height: window.innerHeight } : { width: 1280, height: 800 }
}

export function useFloatingWindows(scope: { accountId: Ref<string | null>, worldId: Ref<string> }) {
  const windows = useState<FloatingWindowEntry[]>('eldra-floating-windows', () => [])

  function storageKey(id: string): string | null {
    return scope.accountId.value ? placementStorageKey(scope.accountId.value, scope.worldId.value, id) : null
  }

  function readPlacement(id: string) {
    const key = storageKey(id)
    if (!key || !import.meta.client) return null
    try {
      return parseStoredPlacement(localStorage.getItem(key))
    } catch {
      return null
    }
  }

  function persist(id: string) {
    const entry = windows.value.find(item => item.id === id)
    const key = storageKey(id)
    if (!entry || !key || !import.meta.client) return
    try {
      localStorage.setItem(key, JSON.stringify({ ...entry.rect, minimized: entry.minimized }))
    } catch {
      // Storage unavailable: placement simply is not remembered.
    }
  }

  function raise(id: string) {
    const index = windows.value.findIndex(item => item.id === id)
    if (index < 0 || index === windows.value.length - 1) return
    const [entry] = windows.value.splice(index, 1)
    windows.value.push(entry!)
  }

  function open(input: OpenFloatingWindow): string {
    const id = windowIdentity(input.kind, input.key)
    const existing = windows.value.find(item => item.id === id)
    if (existing) {
      existing.minimized = false
      existing.rect = clampWindowRect(existing.rect, viewportSize())
      raise(id)
      return id
    }
    const viewport = viewportSize()
    const stored = readPlacement(id)
    const rect = stored
      ? (stored.minimized ? clampFoldedWindowRect : clampWindowRect)(stored, viewport)
      : defaultWindowRect(windows.value.length, viewport, input.size)
    windows.value.push({ id, kind: input.kind, subject: input.subject, title: input.title, rect, minimized: stored?.minimized ?? false })
    return id
  }

  function close(id: string) {
    windows.value = windows.value.filter(item => item.id !== id)
  }

  function closeAll() {
    windows.value = []
  }

  function setRect(id: string, rect: WindowRect) {
    const entry = windows.value.find(item => item.id === id)
    if (entry) entry.rect = (entry.minimized ? clampFoldedWindowRect : clampWindowRect)(rect, viewportSize())
  }

  function setMinimized(id: string, minimized: boolean) {
    const entry = windows.value.find(item => item.id === id)
    if (!entry) return
    entry.minimized = minimized
    // Restored where it was folded, but never partly off-screen.
    if (!minimized) entry.rect = clampWindowRect(entry.rect, viewportSize())
    persist(id)
  }

  function setTitle(id: string, title: string) {
    const entry = windows.value.find(item => item.id === id)
    if (entry) entry.title = title
  }

  // Keeps every window on screen after the viewport changes.
  function reclamp() {
    const viewport = viewportSize()
    for (const entry of windows.value) entry.rect = (entry.minimized ? clampFoldedWindowRect : clampWindowRect)(entry.rect, viewport)
  }

  return { windows, open, close, closeAll, raise, setRect, setMinimized, setTitle, persist, reclamp, minimizedHeight: MINIMIZED_WINDOW_HEIGHT }
}
