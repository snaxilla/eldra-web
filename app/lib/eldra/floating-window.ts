// Floating windows -- pure geometry and placement rules (no DOM). A floating
// window is a movable, resizable, minimizable panel laid over a page without
// blocking it. Everything the user can do with one (drag, resize, keyboard
// nudges, a changed viewport) goes through clampWindowRect so a window can
// never be lost off-screen.

export type WindowRect = { x: number, y: number, width: number, height: number }
export type ViewportSize = { width: number, height: number }

export const WINDOW_MARGIN = 8
export const MIN_WINDOW_WIDTH = 320
export const MIN_WINDOW_HEIGHT = 240
export const MINIMIZED_WINDOW_HEIGHT = 40
export const KEYBOARD_STEP = 16

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

// Keeps a window inside the viewport (minus a margin), at least its minimum
// size unless the viewport itself is smaller.
export function clampWindowRect(rect: WindowRect, viewport: ViewportSize, margin = WINDOW_MARGIN): WindowRect {
  const availableWidth = Math.max(0, viewport.width - margin * 2)
  const availableHeight = Math.max(0, viewport.height - margin * 2)
  const width = Math.min(Math.max(finite(rect.width, MIN_WINDOW_WIDTH), Math.min(MIN_WINDOW_WIDTH, availableWidth)), availableWidth)
  const height = Math.min(Math.max(finite(rect.height, MIN_WINDOW_HEIGHT), Math.min(MIN_WINDOW_HEIGHT, availableHeight)), availableHeight)
  const x = Math.min(Math.max(finite(rect.x, margin), margin), Math.max(margin, viewport.width - width - margin))
  const y = Math.min(Math.max(finite(rect.y, margin), margin), Math.max(margin, viewport.height - height - margin))
  return { x, y, width, height }
}

// A minimized window is only its title bar, so it may sit anywhere that bar
// fits -- even where the whole window would not. Without this a phone held
// sideways (about 390px tall, shorter than a sheet window) pins every folded
// window to the top edge, over the map's top row. The restored size is kept;
// restoring clamps the whole window again.
export function clampFoldedWindowRect(rect: WindowRect, viewport: ViewportSize, margin = WINDOW_MARGIN): WindowRect {
  const clamped = clampWindowRect(rect, viewport, margin)
  const y = Math.min(Math.max(finite(rect.y, margin), margin), Math.max(margin, viewport.height - MINIMIZED_WINDOW_HEIGHT - margin))
  return { ...clamped, y }
}

// Where a new window opens: cascaded from the top right so several do not
// stack exactly on top of each other.
export function defaultWindowRect(index: number, viewport: ViewportSize, size = { width: 420, height: 560 }): WindowRect {
  const offset = (index % 6) * 28
  return clampWindowRect({
    x: viewport.width - size.width - 24 - offset,
    y: 72 + offset,
    width: size.width,
    height: size.height
  }, viewport)
}

export type NudgeKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'

// Keyboard control: arrows move, Shift+arrows resize.
export function nudgeWindowRect(rect: WindowRect, key: NudgeKey, resize: boolean, viewport: ViewportSize, step = KEYBOARD_STEP): WindowRect {
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0
  const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0
  return clampWindowRect(resize
    ? { ...rect, width: rect.width + dx, height: rect.height + dy }
    : { ...rect, x: rect.x + dx, y: rect.y + dy }, viewport)
}

// ---- remembered placement ----------------------------------------------------

export type StoredPlacement = { x: number, y: number, width: number, height: number, minimized: boolean }

// Placement is remembered per Account, World and window identity. It holds
// geometry only -- never any content of the window.
export function placementStorageKey(accountId: string, worldId: string, windowId: string): string {
  return `eldra:floating-window:${accountId}:${worldId}:${windowId}`
}

export const PLACEMENT_KEY_PREFIX = 'eldra:floating-window:'

export function parseStoredPlacement(raw: string | null): StoredPlacement | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    const numbers = [value.x, value.y, value.width, value.height]
    if (!numbers.every(item => typeof item === 'number' && Number.isFinite(item))) return null
    return {
      x: value.x as number,
      y: value.y as number,
      width: value.width as number,
      height: value.height as number,
      minimized: value.minimized === true
    }
  } catch {
    return null
  }
}

// The identity of a window: what kind it is and what it shows. Opening the
// same thing twice raises the existing window instead of making a second.
export function windowIdentity(kind: string, subject: string): string {
  return `${kind}:${subject}`
}
