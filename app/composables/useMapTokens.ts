// World Map tokens and Party roster -- client state. Talks only to
// /api/worlds/:id/maps/:mapId/tokens and /api/worlds/:id/party-rail. The
// server decides what is visible and who may act; `canMove`/`canManage` here
// only shape the interface.
import type { MapTokenView, PartyContext, PartyMember, TokenSourceType } from '~/lib/eldra/map-token'

type PartyRail = { isManager: boolean, contexts: PartyContext[], selectedKey: string, members: PartyMember[] }

const emptyRail = (): PartyRail => ({ isManager: false, contexts: [], selectedKey: '', members: [] })

// 'loading': no answer yet. 'ready': the last read succeeded (an empty list then
// genuinely means "no Party"). 'error': the last read failed for a reason that is
// not a refusal (offline, a 5xx such as Directus "under pressure"); the previous
// roster is kept, so an outage never looks like the Party was removed.
export type PartyRailStatus = 'loading' | 'ready' | 'error'

function statusOf(error: unknown): number {
  const e = error as { statusCode?: number, status?: number, response?: { status?: number } }
  return Number(e?.statusCode ?? e?.status ?? e?.response?.status ?? 0)
}

// A refusal (signed out, no longer a member, World gone) clears what was shown.
// Anything else is an outage and keeps it. Either way the read is reported failed.
export function isRailDenial(error: unknown): boolean {
  const status = statusOf(error)
  return status === 401 || status === 403 || status === 404
}

function errorMessage(error: unknown, fallback: string): string {
  // Refusals explain themselves; anything else gets the plain fallback.
  const e = error as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string } }
  const refusal = Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500
  return refusal ? String(e.data?.statusMessage || e.statusMessage || fallback) : fallback
}

export function useMapTokens(worldId: Ref<string>, mapId: Ref<string>) {
  const tokens = ref<MapTokenView[]>([])
  const rail = ref<PartyRail>(emptyRail())
  const railStatus = ref<PartyRailStatus>('loading')
  const notice = ref('')
  // Only the newest read is applied, so a slow one cannot undo a later change.
  let tokenRead = 0
  let railRead = 0

  const base = () => `/api/worlds/${worldId.value}/maps/${mapId.value}/tokens`
  const storageKey = () => `eldra:party-context:${worldId.value}`

  function storedContext(): string {
    if (!import.meta.client) return ''
    try {
      return localStorage.getItem(storageKey()) || ''
    } catch {
      return ''
    }
  }

  async function load() {
    const read = ++tokenRead
    const forMap = mapId.value
    if (!forMap) {
      tokens.value = []
      return
    }
    try {
      const response = await $fetch<{ tokens: MapTokenView[] }>(base())
      if (read === tokenRead && forMap === mapId.value) tokens.value = response.tokens
    } catch {
      // Fail closed: show nothing rather than something possibly withheld.
      if (read === tokenRead) tokens.value = []
    }
  }

  // Runs only after a read resolved (always in the browser); storage errors are ignored.
  function forgetStoredContext(key: string) {
    if (!key) return
    try {
      if (localStorage.getItem(storageKey()) === key) localStorage.removeItem(storageKey())
    } catch {
      // Nothing stored to forget.
    }
  }

  async function loadRail(context = rail.value.selectedKey || storedContext()) {
    const read = ++railRead
    try {
      const response = await $fetch<PartyRail>(`/api/worlds/${worldId.value}/party-rail`, { query: { context } })
      if (read !== railRead) return
      rail.value = response
      railStatus.value = 'ready'
      // A saved choice the server no longer offers (Party archived, Campaign
      // left, another World's key) is dropped, so the selector asks again
      // instead of silently re-sending it forever.
      if (context && !response.contexts.some(item => item.key === context)) forgetStoredContext(context)
    } catch (error) {
      if (read !== railRead) return
      // A refusal clears what was shown (access is gone), but is still a FAILED
      // read: the rail says "Party unavailable" with Retry. Reporting it as a
      // ready, empty roster made a refused first read look like "no Party" and
      // hid the selector entirely.
      if (isRailDenial(error)) rail.value = emptyRail()
      railStatus.value = 'error'
    }
  }

  // A different signed-in account must never see the previous one's roster,
  // even if the next read fails.
  function resetRail() {
    railRead++
    rail.value = emptyRail()
    railStatus.value = 'loading'
  }

  async function selectContext(key: string) {
    try {
      localStorage.setItem(storageKey(), key)
    } catch {
      // The choice still holds for this visit.
    }
    rail.value = { ...rail.value, selectedKey: key, members: [] }
    railStatus.value = 'loading'
    await loadRail(key)
  }

  // Every write ends by re-reading the authoritative list, success or not.
  async function write<T>(request: () => Promise<T>, failure: string): Promise<T | null> {
    notice.value = ''
    try {
      return await request()
    } catch (error) {
      notice.value = errorMessage(error, failure)
      return null
    } finally {
      await load()
    }
  }

  function place(input: { sourceType: TokenSourceType, sourceRef: string, x: number, y: number, size: number, visible?: boolean, layerId?: string }) {
    return write(() => $fetch<{ token: MapTokenView }>(base(), { method: 'POST', body: input }), 'The token could not be placed.')
  }

  function update(tokenId: string, patch: { x?: number, y?: number, size?: number, name?: string, visibility?: 'world' | 'private' }) {
    // Show the change at once; the re-read confirms or reverts it.
    tokenRead++
    tokens.value = tokens.value.map(token => token.id === tokenId ? { ...token, ...patch } : token)
    return write(() => $fetch(`${base()}/${tokenId}`, { method: 'PATCH', body: patch }), 'The token change was not saved.')
  }

  function remove(tokenId: string) {
    return write(() => $fetch(`${base()}/${tokenId}`, { method: 'DELETE' }), 'The token could not be removed.')
  }

  return { tokens, rail, railStatus, notice, load, loadRail, resetRail, selectContext, place, update, remove }
}
