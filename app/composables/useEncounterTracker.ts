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

// An HTTP answer that says the viewer may no longer have this (authoritative: clear
// protected state), versus no answer or a server fault (an outage: keep what is shown).
const isDenial = (status?: number) => status === 401 || status === 403 || status === 404
const isOutage = (status?: number) => !status || status >= 500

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
  // A Player-facing, NON-navigating prompt: a live encounter was shown to them and
  // they have not opened it yet. Never moves the Player; it only offers "Open".
  const sharedNotice = ref<null | { id: string, title: string }>(null)
  // The roster's "Bring Players to Map" asks the map page (which owns the dialog)
  // to open it for this encounter's map.
  const bringRequest = ref<null | { mapId: string, encounterId: string }>(null)
  // The compact Player turn strip (EncounterTurnStrip.vue): the id of the encounter
  // it is open for, '' when closed. Players get this INSTEAD of the roster window;
  // managers never do (see `present`). Remembered per tab so a reload restores an
  // open strip -- but never an ended encounter, and never one that vanished.
  const stripId = ref('')
  // The last read failed for lack of a connection (no HTTP answer): what is shown is
  // the last known state, not necessarily the current one. Cleared by any good read.
  const stale = ref(false)
  const listLoaded = ref(false)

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

  const stripKey = () => `${storageKey()}:strip`
  function rememberStrip(id: string) {
    if (!import.meta.client) return
    try {
      if (id) sessionStorage.setItem(stripKey(), id)
      else sessionStorage.removeItem(stripKey())
    } catch { /* not remembered */ }
  }
  function setStrip(id: string) {
    stripId.value = id
    rememberStrip(id)
  }

  const ackKey = () => `${storageKey()}:ack`
  function acknowledged(): Set<string> {
    if (!import.meta.client) return new Set()
    try { return new Set(JSON.parse(sessionStorage.getItem(ackKey()) ?? '[]') as string[]) } catch { return new Set() }
  }
  function acknowledge(id: string) {
    if (sharedNotice.value?.id === id) sharedNotice.value = null
    if (!import.meta.client) return
    try {
      const set = acknowledged()
      set.add(id)
      sessionStorage.setItem(ackKey(), JSON.stringify([...set].slice(-50)))
    } catch { /* not remembered */ }
  }
  // Which published, not-yet-ended encounter (if any) this viewer has not yet been told
  // about (a preparing one too: that is when Players enter their initiative). Managers authored it, so they are never prompted.
  function evaluateShared(list: EncounterSummary[]) {
    if (canManage.value) { sharedNotice.value = null; return }
    const seen = acknowledged()
    const next = list.find((item) => item.published && item.status !== 'ended' && !seen.has(item.id))
    sharedNotice.value = next ? { id: next.id, title: next.title } : null
  }

  function describe(fetchError: unknown, fallback: string): string {
    const error = fetchError as FetchFailure | null
    return error?.data?.statusMessage || error?.statusMessage || fallback
  }

  // Access to the World (or to encounters) is gone: drop everything held, so
  // nothing privileged stays on screen.
  function reset() {
    summaries.value = []
    sharedNotice.value = null
    canManage.value = false
    selectedId.value = ''
    view.value = null
    setStrip('')
    stale.value = false
    retryable.value = null
    lastRoll.value = null
    notice.value = 'You no longer have access to this encounter.'
  }

  // Reads the list. `null` means the read FAILED (offline, 5xx): that says nothing
  // about which encounters exist, so a caller must not treat it as "none".
  async function readList(): Promise<EncounterSummary[] | null> {
    try {
      const result = await $fetch<{ canManage: boolean, encounters: EncounterSummary[] }>(base())
      canManage.value = result.canManage
      summaries.value = result.encounters
      stale.value = false
      evaluateShared(result.encounters)
      return result.encounters
    } catch (fetchError) {
      const status = (fetchError as { statusCode?: number, status?: number })?.statusCode ?? (fetchError as { status?: number })?.status
      if (isDenial(status)) {
        reset()
        return []
      }
      if (isOutage(status)) stale.value = true
      error.value = describe(fetchError, 'Could not load encounters')
      return null
    } finally {
      listLoaded.value = true
    }
  }

  async function loadList() {
    return (await readList()) ?? []
  }

  // One shared first read of the list (the map page, `present` and `restoreStrip`
  // all need it before they can decide a presentation): concurrent callers join the
  // same request instead of each issuing their own.
  let listInflight: Promise<unknown> | null = null
  function ensureList(): Promise<unknown> {
    if (listLoaded.value) return Promise.resolve()
    listInflight ??= loadList().finally(() => { listInflight = null })
    return listInflight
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
      stale.value = false
      // A refresh that changes nothing the viewer can see is dropped, so a
      // hidden-only change never re-renders (or flickers) a Player's roster.
      if (view.value?.id === result.encounter.id && view.value.viewDigest === result.encounter.viewDigest) return
      view.value = result.encounter
    } catch (fetchError) {
      if (ticket !== loadSequence) return
      const failure = fetchError as FetchFailure | null
      const status = failure?.statusCode ?? failure?.status
      if (isDenial(status)) {
        // No longer available to this viewer (deleted, unpublished, access removed).
        view.value = null
        selectedId.value = ''
        remember('')
        setStrip('')
        stale.value = false
        notice.value = 'That encounter is no longer available.'
      } else {
        if (isOutage(status)) stale.value = true
        error.value = describe(fetchError, 'Could not load this encounter')
      }
    }
  }

  async function refresh() {
    // With an encounter already open, the list and the open encounter are read
    // together: a live update used to wait for one full round trip before the
    // second even started. (The open view's own 404 handling covers an
    // encounter that vanished from the list.)
    const alreadyOpen = Boolean(selectedId.value)
    const [read] = await Promise.all([readList(), alreadyOpen ? loadView() : Promise.resolve()])
    // A failed read (connection lost) changes nothing: the open encounter, and a
    // Player's strip, stay as they were until a read actually succeeds.
    if (read === null) return
    const list = read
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
      setStrip('')
    }
    if (selectedId.value && (!alreadyOpen || !view.value)) await loadView()
  }

  function select(id: string) {
    if (stripId.value && stripId.value !== id) setStrip('')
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
    if (attached.value === 0) {
      // The roster is closed: only the cheap list is re-read, so a newly shown
      // encounter can still be offered to the Player (see `sharedNotice`).
      if (reason !== 'catch-up' && signalScope !== 'encounters') return
      if (refreshTimer) clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => { refreshTimer = null; void loadList() }, 150)
      return
    }
    if (reason !== 'catch-up' && !SIGNAL_SCOPES.has(signalScope)) return
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => { refreshTimer = null; void refresh() }, 150)
  }

  function attach() {
    attached.value++
    if (attached.value === 1) void refresh()
    // Opening the roster counts as having been told about what is live.
    for (const item of summaries.value) if (item.published) acknowledge(item.id)
  }
  function detach() {
    attached.value = Math.max(0, attached.value - 1)
  }

  // The ONE entry point for "show this viewer the encounter" (Map actions, the
  // publication notice, Bring Players, `?encounter=`). The presentation follows the
  // viewer's actual encounter-management capability as the server reports it:
  //   'roster' -- a manager: the caller opens the full floating roster window;
  //   'strip'  -- everyone else: the compact turn strip, never the roster.
  // Returns null when there is nothing to show (and says so in `notice`).
  async function present(id?: string): Promise<'roster' | 'strip' | null> {
    await ensureList()
    const manager = canManage.value
    const wanted = id
      || (manager ? '' : sharedNotice.value?.id)
      || selectedId.value
      || summaries.value.find((item) => item.published && (item.status === 'running' || item.status === 'paused'))?.id
      || summaries.value.find((item) => item.published && item.status === 'preparing')?.id
      || ''
    if (manager) {
      if (wanted) select(wanted)
      return 'roster'
    }
    if (!wanted || !summaries.value.some((item) => item.id === wanted)) {
      notice.value = 'No encounter is being shown right now.'
      return null
    }
    if (selectedId.value !== wanted) select(wanted)
    setStrip(wanted)
    acknowledge(wanted)
    return 'strip'
  }

  // The Player closes the strip. Nothing re-opens it on its own (a refresh, a
  // reload or a later signal never resurfaces it); only `present` does.
  // The sweep's check (FloatingWindowHost): re-read what the open strip shows, so a
  // membership removed while idle clears it without a signal or a reload.
  async function verifyAccess() {
    if (stripId.value) await refresh()
  }

  function dismissStrip() {
    setStrip('')
  }

  // Reload: bring back a strip that was open, unless that encounter has ended or
  // is no longer shown to this viewer.
  async function restoreStrip() {
    if (!import.meta.client) return
    await ensureList()
    if (canManage.value || stripId.value) return
    let stored = ''
    try { stored = sessionStorage.getItem(stripKey()) ?? '' } catch { /* none */ }
    if (!stored) return
    const item = summaries.value.find((entry) => entry.id === stored)
    if (!item || item.status === 'ended') { rememberStrip(''); return }
    await present(stored)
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
    const result = await post(`${base()}/${selectedId.value}/actions`, { ...op, requestId: globalThis.crypto.randomUUID(), ...guard() }, label)
    // Say what a publish/unpublish actually did, so "Show to players" is never silent.
    if (result && op.type === 'publish') {
      notice.value = 'Shown to players. Players in this World are told, and can open it from Actions → Encounter. It does not open a map for them.'
    } else if (result && op.type === 'unpublish') {
      notice.value = 'Hidden from players. It disappears from their roster without a reload.'
    }
    return result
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

  function requestBring() {
    const item = summaries.value.find((entry) => entry.id === selectedId.value)
    if (item?.mapId) bringRequest.value = { mapId: item.mapId, encounterId: item.id }
    else notice.value = 'This encounter has no map to bring Players to.'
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
    stripId, stale, verifyAccess, listLoaded, ensureList, present, dismissStrip, restoreStrip,
    summaries, canManage, selectedId, view, pending, error, notice, lastRoll, retryable, parties, attached, sharedNotice, acknowledge, bringRequest, requestBring,
    refresh, select, reset, onSignal, addTokenToSelected, attach, detach, command, rollInitiative, retry, create, loadParties, loadList
  }
}

export type EncounterTracker = ReturnType<typeof useEncounterTracker>
