// useEncounterTracker -- the client half of the encounter tracker.
//
// Owns WHICH encounter is shown, its per-viewer view, and every command sent
// to it. The roster window (EncounterRoster.vue) is pure presentation over
// this. It talks only to the encounter routes under /api/worlds/:id/encounters
// -- never to Directus -- and adds NO realtime stream of its own: the map page
// already holds the one World stream and forwards its signals to `onSignal`.
//
// EXACTLY-ONCE: every command carries a fresh `requestId`. If a request fails
// without an HTTP answer (the response may have been lost AFTER the server
// committed), the identical command is kept in `retryable`; `retry()` re-sends
// it with the SAME requestId, so the server replays instead of acting twice.
//
// STALE STATE: a manager's command carries the `expectedRevision` it was built
// against; a Player's carries the `viewDigest` they were shown. On a 409 the
// server returns the fresh view, which replaces the local one -- nothing is
// retried automatically on top of newer state.
import type { EncounterView } from '~/lib/encounters/view-types'

export type EncounterSummary = {
  id: string
  title: string
  status: EncounterView['status']
  round: number
  published: boolean
  mapId?: string | null
  legacy?: boolean
}

// What ofetch throws: an HTTP failure carries a status and the server's message.
type FetchFailure = { statusCode?: number, status?: number, statusMessage?: string, data?: { statusMessage?: string, data?: { encounter?: EncounterView } } }

export type PartyContextOption = { key: string, label: string }

type Retryable = { path: string, body: Record<string, unknown>, label: string }

const SIGNAL_SCOPES = new Set(['encounters', 'tokens', 'map', 'layer-stack'])

export function useEncounterTracker(scope: { worldId: Ref<string>, accountId: Ref<string | null> }) {
  const summaries = ref<EncounterSummary[]>([])
  const canManage = ref(false)
  const selectedId = ref('')
  const view = ref<EncounterView | null>(null)
  const pending = ref(false)
  const error = ref('')
  const notice = ref('')
  const lastRoll = ref<{ total: number, visibility: 'private' | 'table' } | null>(null)
  const retryable = ref<Retryable | null>(null)
  const parties = ref<PartyContextOption[]>([])
  const attached = ref(0)

  let loadSequence = 0
  let refreshTimer: ReturnType<typeof setTimeout> | null = null

  const base = () => `/api/worlds/${scope.worldId.value}/encounters`
  const storageKey = () => `eldra:encounter:${scope.accountId.value ?? 'anon'}:${scope.worldId.value}`

  function remember(id: string) {
    if (!import.meta.client) return
    try {
      if (id) localStorage.setItem(storageKey(), id)
      else localStorage.removeItem(storageKey())
    } catch { /* not remembered */ }
  }

  function describe(fetchError: unknown, fallback: string): string {
    const error = fetchError as FetchFailure | null
    return error?.data?.statusMessage || error?.statusMessage || fallback
  }

  // Access to the World (or to encounters) is gone: drop everything held, so
  // nothing privileged stays on screen.
  function reset() {
    summaries.value = []
    canManage.value = false
    selectedId.value = ''
    view.value = null
    retryable.value = null
    lastRoll.value = null
    notice.value = 'You no longer have access to this encounter.'
  }

  async function loadList() {
    try {
      const result = await $fetch<{ canManage: boolean, encounters: EncounterSummary[] }>(base())
      canManage.value = result.canManage
      summaries.value = result.encounters
      return result.encounters
    } catch (fetchError) {
      const status = (fetchError as { statusCode?: number, status?: number })?.statusCode ?? (fetchError as { status?: number })?.status
      if (status === 401 || status === 403) {
        reset()
        return []
      }
      error.value = describe(fetchError, 'Could not load encounters')
      return []
    }
  }

  async function loadView() {
    if (!selectedId.value) {
      view.value = null
      return
    }
    const ticket = ++loadSequence
    try {
      const result = await $fetch<{ available: true, encounter: EncounterView }>(`${base()}/${selectedId.value}`)
      if (ticket !== loadSequence) return
      // A refresh that changes nothing the viewer can see is dropped, so a
      // hidden-only change never re-renders (or flickers) a Player's roster.
      if (view.value?.id === result.encounter.id && view.value.viewDigest === result.encounter.viewDigest) return
      view.value = result.encounter
    } catch (fetchError) {
      if (ticket !== loadSequence) return
      const failure = fetchError as FetchFailure | null
      const status = failure?.statusCode ?? failure?.status
      if (status === 404 || status === 403) {
        // No longer available to this viewer (deleted, unpublished, access removed).
        view.value = null
        selectedId.value = ''
        remember('')
        notice.value = 'That encounter is no longer available.'
      } else {
        error.value = describe(fetchError, 'Could not load this encounter')
      }
    }
  }

  async function refresh() {
    const list = await loadList()
    if (!selectedId.value) {
      let remembered = ''
      if (import.meta.client) {
        try { remembered = localStorage.getItem(storageKey()) ?? '' } catch { /* none */ }
      }
      const live = list.find((item) => item.status === 'running' || item.status === 'paused')
      const pick = list.find((item) => item.id === remembered) ?? live
      if (pick) selectedId.value = pick.id
    } else if (!list.some((item) => item.id === selectedId.value)) {
      selectedId.value = ''
      view.value = null
    }
    await loadView()
  }

  function select(id: string) {
    selectedId.value = id
    view.value = null
    error.value = ''
    notice.value = ''
    retryable.value = null
    remember(id)
    void loadView()
  }

  // The World stream's signals (forwarded by the map page). Debounced so a
  // burst of changes costs one read.
  function onSignal(signalScope: string, reason: 'broadcast' | 'catch-up' = 'broadcast') {
    if (attached.value === 0) return
    if (reason !== 'catch-up' && !SIGNAL_SCOPES.has(signalScope)) return
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => { refreshTimer = null; void refresh() }, 150)
  }

  function attach() {
    attached.value++
    if (attached.value === 1) void refresh()
  }
  function detach() {
    attached.value = Math.max(0, attached.value - 1)
  }

  async function post(path: string, body: Record<string, unknown>, label: string) {
    pending.value = true
    error.value = ''
    notice.value = ''
    try {
      const result = await $fetch<{ ok: true, encounter: EncounterView, roll?: { total: number, visibility: 'private' | 'table' } | null }>(path, { method: 'POST', body })
      retryable.value = null
      view.value = result.encounter
      lastRoll.value = result.roll ?? null
      void loadList()
      return result
    } catch (fetchError) {
      const failure = fetchError as FetchFailure | null
      const status = failure?.statusCode ?? failure?.status
      if (!status) {
        // No answer at all: the command MAY have committed. Keep it verbatim
        // (same requestId) so retrying cannot apply it twice.
        retryable.value = { path, body, label }
        error.value = `${label}: no response. Retry to confirm it — it will not be applied twice.`
      } else {
        const fresh = failure?.data?.data?.encounter
        if (fresh) view.value = fresh
        error.value = status === 409 && fresh
          ? `${describe(fetchError, 'That changed')} The latest state is shown.`
          : describe(fetchError, `${label} failed`)
      }
      return null
    } finally {
      pending.value = false
    }
  }

  function guard(): Record<string, unknown> {
    const current = view.value
    if (!current) return {}
    // A manager guards with the revision; a Player with the digest of what
    // they were shown (they are never given a revision).
    return current.canManage ? { expectedRevision: current.revision } : { expectedView: current.viewDigest }
  }

  // Sends one encounter command (see server/utils/encounter-command-parse.ts).
  async function command(op: Record<string, unknown>, label = 'Update') {
    if (!selectedId.value || pending.value) return null
    return post(`${base()}/${selectedId.value}/actions`, { ...op, requestId: globalThis.crypto.randomUUID(), ...guard() }, label)
  }

  // The token context menu's "Add to Encounter": adds to the selected (or the
  // single live) encounter, and says so when there is none to add to.
  async function addTokenToSelected(tokenId: string) {
    await refresh()
    if (!selectedId.value || !view.value) {
      notice.value = 'Create or select an encounter first, then add the token.'
      return null
    }
    return command({ type: 'add-token', tokenId }, 'Add')
  }

  async function rollInitiative(combatantId: string, visibility: 'private' | 'table') {
    if (!selectedId.value || pending.value) return null
    return post(`${base()}/${selectedId.value}/initiative-roll`, {
      combatantId, visibility, requestId: globalThis.crypto.randomUUID(), ...guard()
    }, 'Roll initiative')
  }

  async function retry() {
    const pendingCommand = retryable.value
    if (!pendingCommand || pending.value) return null
    return post(pendingCommand.path, pendingCommand.body, pendingCommand.label)
  }

  async function create(title: string, mapId: string) {
    pending.value = true
    error.value = ''
    try {
      const result = await $fetch<{ encounter: { id: string } }>(base(), { method: 'POST', body: { title, mapId } })
      await loadList()
      select(String(result.encounter.id))
      return true
    } catch (fetchError) {
      error.value = describe(fetchError, 'Could not create the encounter')
      return false
    } finally {
      pending.value = false
    }
  }

  async function loadParties() {
    try {
      const rail = await $fetch<{ contexts: Array<{ key: string, campaignName: string, partyName: string | null }> }>(
        `/api/worlds/${scope.worldId.value}/party-rail`
      )
      parties.value = rail.contexts.map((context) => ({
        key: context.key,
        label: context.partyName ? `${context.campaignName} — ${context.partyName}` : context.campaignName
      }))
    } catch {
      parties.value = []
    }
  }

  onBeforeUnmount(() => { if (refreshTimer) clearTimeout(refreshTimer) })

  return {
    summaries, canManage, selectedId, view, pending, error, notice, lastRoll, retryable, parties, attached,
    refresh, select, reset, onSignal, addTokenToSelected, attach, detach, command, rollInitiative, retry, create, loadParties, loadList
  }
}

export type EncounterTracker = ReturnType<typeof useEncounterTracker>
