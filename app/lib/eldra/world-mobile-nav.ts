// Phone navigation model -- pure rules behind WorldMobileNav.vue (no DOM, no
// Nuxt). The phone bar has four places: the World Map, My Character, Chat and
// More (every other World section, through the existing navigation drawer).
// These functions decide which one the current route belongs to, what the
// More tab is labelled while it stands for a section, and where Map and
// My Character lead.
import type { WorldNavItem } from '~/lib/eldra/world-nav'

export type MobileNavPlace = 'map' | 'character' | 'more'

export type MobileNavLocation = {
  place: MobileNavPlace
  // The World section the route belongs to, when there is one (shown as the
  // More tab's label so the bar also says where the viewer is).
  section: WorldNavItem | null
}

function pathOnly(path: string): string {
  const bare = String(path || '').split(/[?#]/)[0] || ''
  return bare.length > 1 ? bare.replace(/\/+$/, '') : bare
}

// Character pages: the roster, the creators, and every sheet route.
export function isCharacterPath(path: string, worldId: string): boolean {
  const value = pathOnly(path)
  const base = `/worlds/${worldId}`
  return value === `${base}/characters`
    || value.startsWith(`${base}/characters/`)
    || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/entities/[^/]+/sheet$`).test(value)
}

export function mobileNavLocation(path: string, worldId: string, items: readonly WorldNavItem[]): MobileNavLocation {
  const value = pathOnly(path)
  const base = `/worlds/${worldId}`
  const characters = items.find(item => item.to === `${base}/characters`) ?? null
  if (value === base) return { place: 'map', section: null }
  if (isCharacterPath(value, worldId)) return { place: 'character', section: characters }
  // The most specific section whose route this is (or sits beneath).
  const section = items
    .filter(item => item.to !== base && (value === item.to || value.startsWith(`${item.to}/`)))
    .sort((a, b) => b.to.length - a.to.length)[0] ?? null
  return { place: 'more', section }
}

// Where My Character goes when it is not opened over the map: straight to the
// sheet when the viewer has exactly one character here, otherwise the roster
// (which lists theirs and offers Create Character).
export function myCharacterDestination(worldId: string, mine: readonly { id: string }[]): string {
  return mine.length === 1
    ? `/worlds/${worldId}/characters/${mine[0]!.id}/sheet`
    : `/worlds/${worldId}/characters`
}

// Map returns to the map the viewer was last looking at in THIS World (its
// `?map=` included), never a route from another World or a non-map page.
export function mapReturnDestination(worldId: string, lastMapRoute: string | null | undefined): string {
  const base = `/worlds/${worldId}`
  const candidate = String(lastMapRoute || '')
  return pathOnly(candidate) === base && !candidate.includes('#') ? candidate : base
}

// The in-app Back control on detail pages. `back` is the route the router
// recorded as the previous entry (vue-router's own `history.state.back`); with
// none (a direct visit or reload) there is nothing to go back to, and the
// control leads to the World Map instead.
export function backControl(worldId: string, back: unknown): { kind: 'history' | 'map', label: string } {
  if (typeof back !== 'string' || !back.startsWith('/')) return { kind: 'map', label: 'World Map' }
  const base = `/worlds/${worldId}`
  const path = pathOnly(back)
  if (path === base) return { kind: 'history', label: 'Back to Map' }
  if (path === `${base}/characters` || /\/sheet(-v2)?$/.test(path)) return { kind: 'history', label: path.endsWith(`${base}/characters`) ? 'Back to Characters' : 'Back to Sheet' }
  return { kind: 'history', label: 'Back' }
}
