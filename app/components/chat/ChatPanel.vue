<script setup lang="ts">
// The one chat interface, hosted by the sheet rail or the floating window.
// Lists conversations, or shows the selected one with its composer.
import { CHAT_BODY_MAX_LENGTH, highestViewedSeq, newChatRecipients, type ChatConversation } from '~/lib/eldra/chat'

const props = defineProps<{
  // Narrow screens: Enter makes a new line and the button sends.
  narrow?: boolean
}>()

const chat = useWorldChat()
const { state, selected, conversations } = chat

const key = computed(() => selected.value?.key ?? '')
const thread = computed(() => state.value.threads[key.value])
const messages = computed(() => thread.value?.messages ?? [])
const draft = computed(() => state.value.drafts[key.value]?.body ?? '')
const sendState = computed(() => state.value.sends[key.value])
const showPeople = ref(false)
const showNewMessages = ref(false)
const inviteId = ref('')
const scroller = shallowRef<HTMLElement | null>(null)
const composer = shallowRef<HTMLTextAreaElement | null>(null)

// "Send Message…" from the map asks for the cursor in the composer.
async function focusComposerIfAsked() {
  if (!state.value.composePending) return
  await nextTick()
  if (!composer.value) return
  composer.value.focus()
  state.value.composePending = false
}
watch(() => [state.value.composePending, composer.value], focusComposerIfAsked)
onMounted(focusComposerIfAsked)

const groups = computed(() => {
  const campaigns = new Map<string, { name: string, items: ChatConversation[] }>()
  const direct: ChatConversation[] = []
  for (const conversation of conversations.value) {
    if (!conversation.campaignId) {
      direct.push(conversation)
      continue
    }
    const group = campaigns.get(conversation.campaignId) ?? { name: conversation.campaignName ?? 'Campaign', items: [] }
    group.items.push(conversation)
    campaigns.set(conversation.campaignId, group)
  }
  direct.sort((a, b) => b.lastSeq - a.lastSeq)
  return { campaigns: [...campaigns.entries()], direct }
})

const newRecipients = computed(() => {
  const overview = state.value.overview
  if (!overview) return []
  return newChatRecipients(state.value.worldId, overview.accountId, overview.people, groups.value.direct)
})

function startDirect(event: Event) {
  const element = event.target as HTMLSelectElement
  const accountId = element.value
  element.value = ''
  if (!accountId || !state.value.overview) return
  chat.select(directKeyFor(accountId))
}

function directKeyFor(accountId: string) {
  const [a, b] = [state.value.overview!.accountId, accountId].sort()
  return `direct:${state.value.worldId}:${a}:${b}`
}

function atBottom(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 32
}

// "Viewed" means on screen in a visible tab, not merely delivered.
function markViewed() {
  const element = scroller.value
  if (!element || !key.value || element.clientHeight === 0 || document.visibilityState !== 'visible') return
  const view = element.getBoundingClientRect()
  const items = Array.from(element.querySelectorAll<HTMLElement>('[data-seq]'), (item) => {
    const box = item.getBoundingClientRect()
    return { seq: Number(item.dataset.seq), top: box.top, bottom: box.bottom }
  })
  void chat.markRead(key.value, highestViewedSeq(items, view))
}

function onScroll() {
  if (scroller.value && atBottom(scroller.value)) showNewMessages.value = false
  markViewed()
}

function scrollToBottom() {
  const element = scroller.value
  if (!element) return
  element.scrollTop = element.scrollHeight
  showNewMessages.value = false
  markViewed()
}

// Runs before the DOM changes, so the reader's position can be kept.
watch(messages, (next, previous) => {
  const element = scroller.value
  if (!element) return
  const stick = !previous?.length || atBottom(element)
  const height = element.scrollHeight
  const top = element.scrollTop
  const prepended = Boolean(previous?.length && next[0] && next[0].seq < previous[0]!.seq)
  const last = next.at(-1)
  const appended = Boolean(previous?.length && last && last.seq > previous.at(-1)!.seq)
  const own = last?.senderAccountId === state.value.accountId

  void nextTick(() => {
    if (stick || (appended && own)) return scrollToBottom()
    if (prepended) element.scrollTop = top + (element.scrollHeight - height)
    if (appended) showNewMessages.value = true
    markViewed()
  })
}, { flush: 'pre' })

watch(key, () => {
  showPeople.value = false
  showNewMessages.value = false
  void nextTick(scrollToBottom)
})

watch(() => selected.value?.unread, () => void nextTick(markViewed))

onMounted(() => {
  if (key.value) void chat.catchUp(key.value)
  void nextTick(scrollToBottom)
  document.addEventListener('visibilitychange', markViewed)
})
onBeforeUnmount(() => document.removeEventListener('visibilitychange', markViewed))

function onKeydown(event: KeyboardEvent) {
  if (props.narrow || event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void chat.send(key.value)
}

function invite() {
  if (!inviteId.value) return
  void chat.changeGuest(key.value, inviteId.value, 'add')
  inviteId.value = ''
}

function timeLabel(value: string) {
  const date = new Date(value)
  const sameDay = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(undefined, sameDay
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col text-sm text-eldra-text"
    data-chat-panel
  >
    <p
      v-if="state.error"
      class="shrink-0 border-b border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200"
      role="alert"
    >
      {{ state.error }}
    </p>

    <!-- Conversation list -->
    <div
      v-if="!selected"
      class="min-h-0 flex-1 overflow-y-auto px-3 py-2"
    >
      <p
        v-if="!state.overview"
        class="text-xs text-eldra-text-faint"
      >
        Loading conversations…
      </p>
      <template v-else>
        <section
          v-for="[campaignId, group] in groups.campaigns"
          :key="campaignId"
          class="mb-3"
        >
          <h3 class="mb-1 text-[0.65rem] uppercase tracking-[0.18em] text-eldra-text-faint">
            Campaign · {{ group.name }}
          </h3>
          <button
            v-for="item in group.items"
            :key="item.key"
            type="button"
            class="flex min-h-10 w-full items-center gap-2 px-2 text-left transition hover:bg-eldra-accent/10"
            @click="chat.select(item.key)"
          >
            <UIcon
              :name="item.kind === 'table' ? 'i-lucide-messages-square' : 'i-lucide-users'"
              class="size-4 shrink-0 text-eldra-text-faint"
            />
            <span class="truncate">{{ item.kind === 'party' ? `Party · ${item.title}` : item.title }}</span>
            <span
              v-if="item.unread"
              class="ml-auto shrink-0 rounded-full bg-eldra-accent px-1.5 text-[0.65rem] font-semibold text-eldra-ink"
            >{{ item.unread > 99 ? '99+' : item.unread }}</span>
          </button>
        </section>

        <section>
          <h3 class="mb-1 text-[0.65rem] uppercase tracking-[0.18em] text-eldra-text-faint">
            Messages
          </h3>
          <button
            v-for="item in groups.direct"
            :key="item.key"
            type="button"
            class="flex min-h-10 w-full items-center gap-2 px-2 text-left transition hover:bg-eldra-accent/10"
            @click="chat.select(item.key)"
          >
            <UIcon
              name="i-lucide-lock"
              class="size-4 shrink-0 text-eldra-text-faint"
            />
            <span class="truncate">{{ item.title }}</span>
            <span
              v-if="item.unread"
              class="ml-auto shrink-0 rounded-full bg-eldra-accent px-1.5 text-[0.65rem] font-semibold text-eldra-ink"
            >{{ item.unread > 99 ? '99+' : item.unread }}</span>
          </button>
          <select
            v-if="newRecipients.length"
            class="mt-1 w-full border border-eldra-accent/24 bg-eldra-panel px-2 py-2 text-base sm:text-sm"
            aria-label="Start a private message"
            @change="startDirect"
          >
            <option value="">
              New private message…
            </option>
            <option
              v-for="person in newRecipients"
              :key="person.accountId"
              :value="person.accountId"
            >
              {{ person.displayName }}
            </option>
          </select>
          <p
            v-if="!groups.direct.length && !newRecipients.length"
            class="text-xs text-eldra-text-faint"
          >
            No one else is in this World yet.
          </p>
        </section>
      </template>
    </div>

    <!-- Selected conversation -->
    <template v-else>
      <div class="flex shrink-0 items-center gap-2 border-b border-eldra-accent/20 px-2 py-1.5">
        <button
          type="button"
          class="inline-flex size-8 shrink-0 items-center justify-center text-eldra-text-soft hover:text-eldra-text-strong"
          aria-label="Back to conversations"
          @click="chat.select('')"
        >
          <UIcon
            name="i-lucide-chevron-left"
            class="size-5"
          />
        </button>
        <div class="min-w-0">
          <p class="truncate font-semibold text-eldra-text-strong">
            {{ selected.kind === 'party' ? `Party · ${selected.title}` : selected.title }}
          </p>
          <p class="truncate text-[0.65rem] uppercase tracking-[0.14em] text-eldra-text-faint">
            {{ selected.kind === 'direct' ? 'Private · this World' : selected.campaignName }}
          </p>
        </div>
        <button
          v-if="selected.kind === 'party'"
          type="button"
          class="ml-auto shrink-0 border border-eldra-accent/24 px-2 py-1 text-xs"
          :aria-expanded="showPeople"
          @click="showPeople = !showPeople"
        >
          {{ selected.participants.filter(participant => !participant.suspended).length }} in chat
        </button>
      </div>

      <div
        v-if="showPeople"
        class="max-h-40 shrink-0 overflow-y-auto border-b border-eldra-accent/20 px-3 py-2 text-xs"
      >
        <p class="mb-1 text-eldra-text-faint">
          Players with a character in this Party, plus anyone they invite. Everyone here can read the whole history.
        </p>
        <ul>
          <li
            v-for="participant in selected.participants"
            :key="participant.accountId"
            class="flex min-h-7 items-center gap-2"
          >
            <span class="truncate">{{ participant.displayName }}</span>
            <span
              v-if="participant.invited"
              class="text-eldra-text-faint"
            >{{ participant.suspended ? 'invited, no access' : 'invited' }}</span>
            <button
              v-if="participant.invited && (selected.canManageGuests || participant.accountId === state.accountId)"
              type="button"
              class="ml-auto underline"
              @click="chat.changeGuest(key, participant.accountId, 'remove')"
            >
              Remove
            </button>
          </li>
        </ul>
        <div
          v-if="selected.canManageGuests && selected.inviteCandidates.length"
          class="mt-1 flex gap-2"
        >
          <select
            v-model="inviteId"
            class="min-w-0 flex-1 border border-eldra-accent/24 bg-eldra-panel px-2 py-1"
            aria-label="Invite to Party chat"
          >
            <option value="">
              Invite the GM or a Campaign member…
            </option>
            <option
              v-for="person in selected.inviteCandidates"
              :key="person.accountId"
              :value="person.accountId"
            >
              {{ person.displayName }}
            </option>
          </select>
          <button
            type="button"
            class="border border-eldra-accent/32 px-2 disabled:opacity-50"
            :disabled="!inviteId"
            @click="invite"
          >
            Invite
          </button>
        </div>
      </div>

      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref="scroller"
          class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2"
          data-chat-scroller
          @scroll.passive="onScroll"
        >
          <div
            v-if="thread?.hasMore"
            class="mb-2 text-center"
          >
            <button
              type="button"
              class="border border-eldra-accent/24 px-3 py-1 text-xs disabled:opacity-50"
              :disabled="thread.loading"
              @click="chat.loadOlder(key)"
            >
              {{ thread.loading ? 'Loading…' : 'Load older messages' }}
            </button>
          </div>
          <p
            v-if="thread?.error"
            class="mb-2 text-xs text-red-200"
          >
            {{ thread.error }}
            <button
              type="button"
              class="underline"
              @click="chat.catchUp(key)"
            >
              Try again
            </button>
          </p>
          <p
            v-if="!messages.length && !thread?.loading && !thread?.error"
            class="text-xs text-eldra-text-faint"
          >
            No messages yet.
          </p>
          <ul class="grid gap-2">
            <li
              v-for="message in messages"
              :key="message.id"
              :data-seq="message.seq"
              class="min-w-0 border-l-2 pl-2"
              :class="message.senderAccountId === state.accountId ? 'border-eldra-accent/55' : 'border-eldra-accent/20'"
            >
              <p class="flex items-baseline gap-2 text-[0.7rem] text-eldra-text-faint">
                <span class="truncate font-semibold text-eldra-text-soft">{{ message.senderAccountId === state.accountId ? 'You' : message.senderName }}</span>
                <time :datetime="message.sentAt">{{ timeLabel(message.sentAt) }}</time>
              </p>
              <p class="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                {{ message.body }}
              </p>
            </li>
          </ul>
        </div>
        <button
          v-if="showNewMessages"
          type="button"
          class="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-eldra-accent px-3 py-1 text-xs font-semibold text-eldra-ink shadow-lg"
          @click="scrollToBottom"
        >
          New messages ↓
        </button>
      </div>

      <form
        class="shrink-0 border-t border-eldra-accent/20 px-3 py-2"
        @submit.prevent="chat.send(key)"
      >
        <p
          class="mb-1 text-xs"
          :class="selected.kind === 'direct' ? 'font-semibold text-eldra-text-strong' : 'text-eldra-text-faint'"
          data-chat-destination
        >
          {{ selected.destination }}
        </p>
        <div class="flex items-end gap-2">
          <textarea
            ref="composer"
            :value="draft"
            rows="2"
            :maxlength="CHAT_BODY_MAX_LENGTH"
            :aria-label="selected.destination"
            placeholder="Write a message"
            class="max-h-32 min-h-10 min-w-0 flex-1 resize-none border border-eldra-accent/24 bg-eldra-panel px-2 py-1.5 text-base focus-visible:border-eldra-accent/65 focus-visible:outline-none sm:text-sm"
            @input="chat.setDraft(key, ($event.target as HTMLTextAreaElement).value)"
            @keydown="onKeydown"
          />
          <button
            type="submit"
            class="min-h-10 shrink-0 border border-eldra-accent/32 px-3 text-xs font-semibold text-eldra-text-strong disabled:opacity-50"
            :disabled="!draft.trim() || sendState?.status === 'sending'"
          >
            {{ sendState?.status === 'failed' ? 'Retry' : 'Send' }}
          </button>
        </div>
        <p
          class="mt-1 flex min-h-4 justify-between gap-2 text-[0.65rem] text-eldra-text-faint"
          aria-live="polite"
        >
          <span
            :class="sendState?.status === 'failed' ? 'text-red-300' : ''"
            data-chat-send-state
          >{{ sendState?.status === 'sending' ? 'Sending…' : sendState?.status === 'sent' ? 'Sent' : sendState?.status === 'failed' ? `Not sent: ${sendState.error}. Your text is kept.` : '' }}</span>
          <span v-if="draft.length > CHAT_BODY_MAX_LENGTH - 200">{{ draft.length }}/{{ CHAT_BODY_MAX_LENGTH }}</span>
        </p>
      </form>
    </template>
  </div>
</template>
