// World Chat client state. One store per browser tab, shared by the sheet's
// embedded surface and the floating window so the selected conversation and
// unsent drafts survive navigation between them.
//
// Realtime only says "something changed"; every message and every access
// decision comes from the authorized HTTP routes, re-read after a nudge, a
// reconnect, returning to the tab, and on a slow timer (which is how a lost
// membership is noticed when nothing else happens).
import {
  directConversationKey,
  editDraft,
  mergeChatMessages,
  parseChatPoint,
  totalUnread,
  type ChatConversation,
  type ChatDraft,
  type ChatMessage,
  type ChatOverview,
  type ChatPoint,
  type ChatWindowRect
} from '~/lib/eldra/chat'

type ChatThread = { messages: ChatMessage[], hasMore: boolean, loading: boolean, error: string }
type ChatSendState = { status: 'sending' | 'failed' | 'sent', error: string }

type ChatState = {
  worldId: string
  accountId: string
  overview: ChatOverview | null
  error: string
  open: boolean
  minimized: boolean
  selectedKey: string
  threads: Record<string, ChatThread>
  drafts: Record<string, ChatDraft>
  sends: Record<string, ChatSendState>
  rect: ChatWindowRect | null
  // Where the collapsed Chat button was dragged to; null is the default corner.
  launcher: ChatPoint | null
  // Asks the chat panel to put the cursor in the composer (cleared once done).
  composePending: boolean
}

function emptyState(): ChatState {
  return {
    worldId: '',
    accountId: '',
    overview: null,
    error: '',
    open: false,
    minimized: false,
    selectedKey: '',
    threads: {},
    drafts: {},
    sends: {},
    rect: null,
    launcher: null,
    composePending: false
  }
}

const STORAGE_PREFIX = 'eldra-chat:'
const REFRESH_MS = 30_000
const CATCH_UP_PAGES = 3
const RECONNECT_MIN_MS = 2_000
const RECONNECT_MAX_MS = 30_000

let eventSource: EventSource | null = null
let refreshTimer: ReturnType<typeof setInterval> | null = null
let nudgeTimer: ReturnType<typeof setTimeout> | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let reconnectDelay = 0
// Bumped on every World/account change so a late response is dropped.
let generation = 0
let reported: Record<string, number> = {}

function storageKey(accountId: string, worldId: string) {
  return `${STORAGE_PREFIX}${accountId}:${worldId}`
}

type FetchFailure = {
  statusCode?: number
  status?: number
  response?: { status?: number }
  data?: { statusMessage?: string }
}

function errorStatus(failure: unknown): number {
  const error = failure as FetchFailure | undefined
  return Number(error?.statusCode ?? error?.status ?? error?.response?.status ?? 0)
}

// Typed by the caller. Route inference over every server route is what trips
// TypeScript's instantiation limit elsewhere in the app; no need to add to it.
function request<T = unknown>(url: string, options?: Record<string, unknown>): Promise<T> {
  return ($fetch as unknown as (url: string, options?: Record<string, unknown>) => Promise<T>)(url, options)
}

function newMessageId(): string {
  // randomUUID needs a secure context; a self-hosted install may be plain HTTP.
  return globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function useWorldChat() {
  const state = useState<ChatState>('eldra-chat', emptyState)
  const notices = useHoldingsNotices()

  const conversations = computed(() => state.value.overview?.conversations ?? [])
  const unread = computed(() => totalUnread(conversations.value))

  // A private conversation exists as soon as it is picked, before its first
  // message, so it is described from the World's people.
  function conversationFor(key: string): ChatConversation | null {
    const existing = conversations.value.find(item => item.key === key)
    if (existing) return existing
    const overview = state.value.overview
    const person = overview?.people.find(item =>
      directConversationKey(state.value.worldId, overview.accountId, item.accountId) === key)
    if (!person) return null
    return {
      key,
      kind: 'direct',
      title: person.displayName,
      destination: `Private message to ${person.displayName}`,
      campaignId: null,
      campaignName: null,
      unread: 0,
      lastSeq: 0,
      participants: [],
      inviteCandidates: [],
      canManageGuests: false
    }
  }

  const selected = computed(() => conversationFor(state.value.selectedKey))

  function persist() {
    const { accountId, worldId, open, minimized, selectedKey, drafts, rect, launcher } = state.value
    if (!import.meta.client || !accountId || !worldId) return
    try {
      localStorage.setItem(storageKey(accountId, worldId), JSON.stringify({ open, minimized, selectedKey, drafts, rect, launcher }))
    } catch {
      // Storage full or blocked: the in-memory state still works.
    }
  }

  function restore() {
    const { accountId, worldId } = state.value
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey(accountId, worldId)) || 'null')
      if (!saved) return
      state.value.open ||= Boolean(saved.open)
      state.value.minimized = Boolean(saved.minimized)
      state.value.selectedKey ||= String(saved.selectedKey || '')
      state.value.drafts = { ...saved.drafts, ...state.value.drafts }
      state.value.rect = saved.rect ?? null
      state.value.launcher = parseChatPoint(saved.launcher)
    } catch {
      // Unreadable saved preferences are ignored.
    }
  }

  function forgetConversation(key: string) {
    Reflect.deleteProperty(state.value.threads, key)
    Reflect.deleteProperty(state.value.drafts, key)
    Reflect.deleteProperty(state.value.sends, key)
    Reflect.deleteProperty(reported, key)
    if (state.value.selectedKey === key) state.value.selectedKey = ''
    persist()
  }

  // Drops everything this browser holds for the signed-in Account, including
  // saved drafts. Used on sign-out and account switch.
  function reset() {
    const accountId = state.value.accountId
    deactivate()
    state.value = emptyState()
    if (!import.meta.client || !accountId) return
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(`${STORAGE_PREFIX}${accountId}:`)) localStorage.removeItem(key)
    }
  }

  function handleError(error: unknown, key?: string): string {
    const status = errorStatus(error)
    if (status === 401) {
      reset()
    } else if (status === 403) {
      // No longer allowed in this World: nothing of it stays, drafts included.
      state.value.overview = null
      state.value.threads = {}
      state.value.drafts = {}
      state.value.sends = {}
      state.value.selectedKey = ''
      reported = {}
      persist()
    } else if (status === 404 && key) {
      forgetConversation(key)
      void refresh()
    }
    return (error as FetchFailure | undefined)?.data?.statusMessage || 'Could not reach Chat'
  }

  async function refresh() {
    const { worldId } = state.value
    if (!worldId) return
    const started = generation
    try {
      const overview = await request<ChatOverview>(`/api/worlds/${worldId}/chat/conversations`)
      if (started !== generation) return
      if (state.value.accountId && state.value.accountId !== overview.accountId) {
        reset()
        activate(worldId)
        return
      }
      const first = !state.value.accountId
      state.value.accountId = overview.accountId
      state.value.overview = overview
      state.value.error = ''
      if (first) restore()
      // Anything no longer reachable is removed, content and draft included.
      for (const key of new Set([...Object.keys(state.value.threads), ...Object.keys(state.value.drafts), state.value.selectedKey])) {
        if (key && !conversationFor(key)) forgetConversation(key)
      }
    } catch (error) {
      if (started !== generation) return
      state.value.error = handleError(error)
    }
  }

  function fetchPage(key: string, before?: number) {
    return request<{ messages: ChatMessage[], hasMore: boolean }>(`/api/worlds/${state.value.worldId}/chat/messages`, {
      query: { conversation: key, before }
    })
  }

  // Latest page, then a few further back until it joins what is already
  // loaded. After a longer absence the loaded history is replaced by the
  // latest pages instead, so there is never a hole or an unbounded fetch.
  async function catchUp(key: string) {
    if (!key) return
    const started = generation
    const thread = state.value.threads[key] ??= { messages: [], hasMore: false, loading: false, error: '' }
    const newest = thread.messages.at(-1)?.seq ?? 0
    thread.loading = true
    try {
      let page = await fetchPage(key)
      const incoming = [...page.messages]
      const joined = () => !newest || !page.hasMore || page.messages[0]!.seq <= newest
      for (let extra = 0; extra < CATCH_UP_PAGES && !joined(); extra += 1) {
        page = await fetchPage(key, page.messages[0]!.seq)
        if (started !== generation) return
        incoming.push(...page.messages)
      }
      const current = state.value.threads[key]
      if (started !== generation || !current) return
      const replace = !joined()
      if (!newest || replace) current.hasMore = page.hasMore
      current.messages = mergeChatMessages(replace ? [] : current.messages, incoming)
      current.error = ''
    } catch (error) {
      if (started !== generation) return
      const message = handleError(error, key)
      const current = state.value.threads[key]
      if (current) current.error = message
    } finally {
      const current = state.value.threads[key]
      if (current) current.loading = false
    }
  }

  async function loadOlder(key: string) {
    const thread = state.value.threads[key]
    const oldest = thread?.messages[0]?.seq
    if (!thread || !oldest || thread.loading) return
    const started = generation
    thread.loading = true
    try {
      const page = await fetchPage(key, oldest)
      const current = state.value.threads[key]
      if (started !== generation || !current) return
      current.messages = mergeChatMessages(current.messages, page.messages)
      current.hasMore = page.hasMore
      current.error = ''
    } catch (error) {
      if (started === generation && state.value.threads[key]) state.value.threads[key]!.error = handleError(error, key)
    } finally {
      const current = state.value.threads[key]
      if (current) current.loading = false
    }
  }

  function select(key: string) {
    state.value.selectedKey = key
    persist()
    if (key) void catchUp(key)
  }

  function setOpen(open: boolean) {
    state.value.open = open
    state.value.minimized = false
    persist()
    if (open && state.value.selectedKey) void catchUp(state.value.selectedKey)
  }

  // Opens the private conversation with one Account, ready to compose. The
  // person must be in the server-provided overview (a World member who can be
  // messaged); nothing is created or sent, and the thread is the one the key
  // already names, so an existing conversation is reused.
  async function openDirect(accountId: string): Promise<boolean> {
    await refresh()
    const overview = state.value.overview
    if (!overview || !overview.people.some(person => person.accountId === accountId)) return false
    select(directConversationKey(state.value.worldId, overview.accountId, accountId))
    setOpen(true)
    state.value.composePending = true
    return true
  }

  function setMinimized(minimized: boolean) {
    state.value.minimized = minimized
    persist()
  }

  function setRect(rect: ChatWindowRect) {
    state.value.rect = rect
    persist()
  }

  function setLauncher(launcher: ChatPoint | null) {
    state.value.launcher = launcher
    persist()
  }

  function setDraft(key: string, body: string) {
    if (!body) Reflect.deleteProperty(state.value.drafts, key)
    else state.value.drafts[key] = editDraft(state.value.drafts[key], body, newMessageId)
    if (state.value.sends[key]?.status !== 'sending') Reflect.deleteProperty(state.value.sends, key)
    persist()
  }

  async function send(key: string) {
    const draft = state.value.drafts[key]
    if (!draft?.body.trim() || state.value.sends[key]?.status === 'sending') return
    const started = generation
    state.value.sends[key] = { status: 'sending', error: '' }
    try {
      const response = await request<{ message: ChatMessage }>(`/api/worlds/${state.value.worldId}/chat/messages`, {
        method: 'POST',
        body: {
          conversation: key,
          body: draft.body,
          clientMessageId: draft.clientMessageId,
          senderAccountId: state.value.accountId
        }
      })
      if (started !== generation) return
      const thread = state.value.threads[key]
      if (thread) thread.messages = mergeChatMessages(thread.messages, [response.message])
      // Text typed while this was in flight is a new draft and stays.
      if (state.value.drafts[key]?.clientMessageId === draft.clientMessageId) Reflect.deleteProperty(state.value.drafts, key)
      state.value.sends[key] = { status: 'sent', error: '' }
      persist()
      void refresh()
    } catch (error) {
      if (started !== generation) return
      // The session belongs to someone else now: the next overview says who
      // and drops everything held for the previous Account.
      if (errorStatus(error) === 409) {
        await refresh()
        return
      }
      const message = handleError(error, key)
      if (state.value.drafts[key]) state.value.sends[key] = { status: 'failed', error: message }
    }
  }

  async function markRead(key: string, seq: number) {
    const conversation = conversations.value.find(item => item.key === key)
    if (!seq || (reported[key] ?? 0) >= seq) return
    // "Nothing unread" only covers what the list knows about; a message can be on
    // screen before the list has caught up, and must still be reported.
    if (conversation && conversation.unread === 0 && seq <= conversation.lastSeq) return
    reported[key] = seq
    try {
      await request(`/api/worlds/${state.value.worldId}/chat/read`, { method: 'POST', body: { conversation: key, seq } })
      if (conversation && seq >= conversation.lastSeq) conversation.unread = 0
      else void refresh()
    } catch (error) {
      Reflect.deleteProperty(reported, key)
      handleError(error, key)
    }
  }

  async function changeGuest(key: string, accountId: string, action: 'add' | 'remove') {
    try {
      await request(`/api/worlds/${state.value.worldId}/chat/guests`, {
        method: action === 'add' ? 'POST' : 'DELETE',
        body: { conversation: key, accountId }
      })
      await refresh()
    } catch (error) {
      // 403 here means "not yours to change", not "no longer in this World".
      if (errorStatus(error) === 403) await refresh()
      state.value.error = errorStatus(error) === 403
        ? (error as FetchFailure).data?.statusMessage ?? 'Not allowed'
        : handleError(error, key)
    }
  }

  function sync() {
    void refresh()
    if (state.value.open && !state.value.minimized && state.value.selectedKey) void catchUp(state.value.selectedKey)
  }

  function onVisibility() {
    if (document.visibilityState === 'visible') sync()
  }

  function deactivate() {
    generation += 1
    reported = {}
    eventSource?.close()
    eventSource = null
    if (refreshTimer) clearInterval(refreshTimer)
    if (nudgeTimer) clearTimeout(nudgeTimer)
    if (reconnectTimer) clearTimeout(reconnectTimer)
    refreshTimer = nudgeTimer = reconnectTimer = null
    reconnectDelay = 0
    if (import.meta.client) document.removeEventListener('visibilitychange', onVisibility)
  }

  function connect(worldId: string) {
    const source = new EventSource(`/api/worlds/${worldId}/chat/stream`)
    eventSource = source
    // Also fires after every reconnect: that is the catch-up.
    source.addEventListener('open', () => {
      reconnectDelay = 0
      sync()
    })
    source.addEventListener('chat', () => {
      if (nudgeTimer) clearTimeout(nudgeTimer)
      nudgeTimer = setTimeout(sync, 150)
    })
    // Private reward notices ride the same connection.
    source.addEventListener('notice', (event) => {
      void notices.handle(worldId, (event as MessageEvent).data)
    })
    // A dropped connection is retried by the browser (readyState CONNECTING).
    // A non-200 answer, such as a proxy's 502 while the app restarts, closes
    // the source for good, so that case is retried here.
    source.addEventListener('error', () => {
      if (source.readyState !== EventSource.CLOSED || eventSource !== source) return
      reconnectDelay = Math.min(reconnectDelay * 2 || RECONNECT_MIN_MS, RECONNECT_MAX_MS)
      reconnectTimer = setTimeout(() => connect(worldId), reconnectDelay)
    })
  }

  function activate(worldId: string) {
    if (!import.meta.client) return
    if (state.value.worldId === worldId && eventSource) return
    deactivate()
    if (state.value.worldId !== worldId) {
      state.value = { ...emptyState(), worldId }
      notices.forget()
    }
    connect(worldId)
    refreshTimer = setInterval(sync, REFRESH_MS)
    document.addEventListener('visibilitychange', onVisibility)
    void refresh()
  }

  return {
    state,
    conversations,
    selected,
    unread,
    activate,
    deactivate,
    reset,
    refresh,
    select,
    openDirect,
    setOpen,
    setMinimized,
    setRect,
    setLauncher,
    setDraft,
    send,
    loadOlder,
    catchUp,
    markRead,
    changeGuest
  }
}
