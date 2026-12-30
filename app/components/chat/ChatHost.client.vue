<script setup lang="ts">
// Mounted once in app.vue: connects Chat while inside a World and shows the
// floating button and window everywhere the sheet rail is not already
// showing it. Narrow screens get a full-height panel instead of a window.
import ChatPanel from '~/components/chat/ChatPanel.vue'
import {
  clampChatLauncher,
  clampChatWindowRect,
  defaultChatWindowRect,
  isChatLauncherDrag,
  type ChatWindowRect
} from '~/lib/eldra/chat'

const route = useRoute()
const auth = useAuth()
const chat = useWorldChat()
const { state, unread } = chat
// Set by the sheet rail while it can host Chat.
const embedded = useState<boolean>('eldra-chat-embedded', () => false)
// Set by the World workspace's phone navigation, which has its own Chat tab:
// on a phone the floating launcher would be a second Chat button beside it.
const mobileNavPresent = useState<boolean>('eldra-mobile-nav-present', () => false)

const worldId = computed(() => route.path.match(/^\/worlds\/(\d+)(?:\/|$)/)?.[1] ?? '')

const viewport = ref({ width: window.innerWidth, height: window.innerHeight })
const visual = ref({ height: window.innerHeight, top: 0 })
const narrow = computed(() => viewport.value.width < 768)

function onResize() {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  onVisualViewport()
}

// Keeps the composer above an on-screen keyboard.
function onVisualViewport() {
  const box = window.visualViewport
  visual.value = { height: box?.height ?? window.innerHeight, top: box?.offsetTop ?? 0 }
}

onMounted(() => {
  window.addEventListener('resize', onResize)
  window.visualViewport?.addEventListener('resize', onVisualViewport)
  window.visualViewport?.addEventListener('scroll', onVisualViewport)
  onResize()
  if (!auth.state.value.ready) void auth.fetchMe().catch(() => {})
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  window.visualViewport?.removeEventListener('resize', onVisualViewport)
  window.visualViewport?.removeEventListener('scroll', onVisualViewport)
  chat.deactivate()
})

watch(() => auth.state.value.accountId, (accountId, previous) => {
  if (previous && accountId !== previous) chat.reset()
  if (accountId && worldId.value) chat.activate(worldId.value)
})

watch(
  [worldId, () => auth.state.value.ready && auth.state.value.authenticated],
  ([id, signedIn]) => {
    if (id && signedIn) chat.activate(id)
    else chat.deactivate()
  },
  { immediate: true }
)

const active = computed(() => Boolean(worldId.value) && auth.state.value.authenticated && state.value.worldId === worldId.value && Boolean(state.value.overview))
const hostedElsewhere = computed(() => embedded.value && !narrow.value)
const showPanel = computed(() => active.value && state.value.open && !hostedElsewhere.value && (narrow.value || !state.value.minimized))

const rect = computed(() => state.value.rect
  ? clampChatWindowRect(state.value.rect, viewport.value)
  : defaultChatWindowRect(viewport.value))

const windowStyle = computed(() => narrow.value
  ? { left: '0px', top: `${visual.value.top}px`, width: '100%', height: `${visual.value.height}px` }
  : { left: `${rect.value.x}px`, top: `${rect.value.y}px`, width: `${rect.value.width}px`, height: `${rect.value.height}px` })

// The collapsed button: a press opens Chat, a press that travels moves it.
const launcher = shallowRef<HTMLButtonElement | null>(null)
const launcherSize = ref({ width: 0, height: 0 })
let launcherDragged = false
let endLauncherDrag: (() => void) | null = null

// The unread badge changes the width, so it is re-read along with the element.
watch([launcher, unread], () => {
  if (launcher.value) launcherSize.value = { width: launcher.value.offsetWidth, height: launcher.value.offsetHeight }
}, { flush: 'post' })

const launcherStyle = computed(() => {
  if (!state.value.launcher) {
    return { right: 'calc(0.75rem + env(safe-area-inset-right))', bottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }
  }
  const point = clampChatLauncher(state.value.launcher, launcherSize.value, viewport.value)
  return { left: `${point.x}px`, top: `${point.y}px` }
})

function pressLauncher(event: PointerEvent) {
  launcherDragged = false
  const element = launcher.value
  if (!element || event.button !== 0 || !event.isPrimary) return
  // Nothing underneath (the map, above all) is to see this gesture.
  event.preventDefault()
  event.stopPropagation()
  endLauncherDrag?.()
  element.setPointerCapture(event.pointerId)
  const box = element.getBoundingClientRect()
  const origin = { x: event.clientX, y: event.clientY }

  function onMove(move: PointerEvent) {
    if (move.pointerId !== event.pointerId) return
    const dx = move.clientX - origin.x
    const dy = move.clientY - origin.y
    launcherDragged ||= isChatLauncherDrag(dx, dy, event.pointerType)
    if (!launcherDragged) return
    chat.setLauncher(clampChatLauncher({ x: box.left + dx, y: box.top + dy }, box, viewport.value))
  }
  function onEnd() {
    element!.removeEventListener('pointermove', onMove)
    element!.removeEventListener('lostpointercapture', onEnd)
    endLauncherDrag = null
  }
  element.addEventListener('pointermove', onMove)
  // Follows pointerup and pointercancel alike.
  element.addEventListener('lostpointercapture', onEnd)
  endLauncherDrag = onEnd
}

function clickLauncher(event: MouseEvent) {
  // A keyboard activation has no click count and is never the end of a drag.
  if (launcherDragged && event.detail > 0) return
  chat.setOpen(true)
}

// Phone: Chat is a full-screen panel, so it behaves like one -- focus moves
// in when it opens, Escape closes it (listened for on the window, since a
// disabled Send button after sending leaves focus on the page body), and focus
// returns to whatever opened it (the mobile nav's Chat tab, usually).
const panel = ref<HTMLElement | null>(null)
let panelOpener: HTMLElement | null = null
function onPanelKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  event.preventDefault()
  chat.setOpen(false)
}
watch(() => showPanel.value && narrow.value, async (shownOnPhone) => {
  if (shownOnPhone) {
    panelOpener = document.activeElement as HTMLElement | null
    window.addEventListener('keydown', onPanelKeydown)
    await nextTick()
    panel.value?.querySelector<HTMLElement>('button, [href], input, select, textarea')?.focus({ preventScroll: true })
    return
  }
  window.removeEventListener('keydown', onPanelKeydown)
  if (panelOpener && document.contains(panelOpener)) panelOpener.focus({ preventScroll: true })
  panelOpener = null
}, { immediate: true })
onBeforeUnmount(() => window.removeEventListener('keydown', onPanelKeydown))

// Header drag moves, the corner grip resizes.
function startDrag(event: PointerEvent, mode: 'move' | 'resize') {
  if (narrow.value || event.button !== 0 || (mode === 'move' && (event.target as HTMLElement).closest('button'))) return
  event.preventDefault()
  const start: ChatWindowRect = { ...rect.value }
  const origin = { x: event.clientX, y: event.clientY }

  function onMove(move: PointerEvent) {
    const dx = move.clientX - origin.x
    const dy = move.clientY - origin.y
    chat.setRect(clampChatWindowRect(mode === 'move'
      ? { ...start, x: start.x + dx, y: start.y + dy }
      : { ...start, width: start.width + dx, height: start.height + dy }, viewport.value))
  }
  function onEnd() {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onEnd)
    window.removeEventListener('pointercancel', onEnd)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onEnd)
  window.addEventListener('pointercancel', onEnd)
}
</script>

<template>
  <template v-if="active && !embedded && !(narrow && mobileNavPresent)">
    <button
      v-if="!state.open || (state.minimized && !narrow)"
      ref="launcher"
      type="button"
      class="fixed z-[60] inline-flex h-12 touch-none select-none items-center gap-2 whitespace-nowrap border border-eldra-accent/32 bg-eldra-panel/95 px-4 text-sm font-semibold text-eldra-text-strong shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur hover:border-eldra-accent/55"
      :style="launcherStyle"
      title="Chat (drag to move)"
      :aria-label="unread ? `Open Chat, ${unread} unread` : 'Open Chat'"
      data-chat-button
      @pointerdown="pressLauncher"
      @click="clickLauncher"
    >
      <UIcon
        name="i-lucide-message-circle"
        class="size-5"
      />
      <span>Chat</span>
      <span
        v-if="unread"
        class="rounded-full bg-eldra-accent px-1.5 text-xs text-eldra-ink"
        data-chat-unread
      >{{ unread > 99 ? '99+' : unread }}</span>
    </button>
  </template>

  <section
    v-if="showPanel"
    ref="panel"
    class="fixed flex flex-col border-eldra-accent/32 bg-eldra-ink shadow-[0_16px_48px_rgba(0,0,0,0.55)]"
    :class="narrow ? 'z-[110] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]' : 'z-[60] border'"
    :style="windowStyle"
    aria-label="Chat"
    data-chat-window
  >
    <header
      class="flex h-11 shrink-0 items-center gap-2 border-b border-eldra-accent/20 bg-eldra-panel px-3"
      :class="narrow ? '' : 'cursor-move touch-none select-none'"
      @pointerdown="startDrag($event, 'move')"
    >
      <UIcon
        name="i-lucide-message-circle"
        class="size-4 text-eldra-text-faint"
      />
      <span class="text-xs font-semibold uppercase tracking-[0.18em] text-eldra-text-soft">Chat</span>
      <div class="ml-auto" />
      <button
        v-if="state.launcher"
        type="button"
        class="inline-flex size-8 items-center justify-center text-eldra-text-faint hover:text-eldra-text-strong"
        aria-label="Reset Chat button position"
        title="Reset Chat button position"
        @click="chat.setLauncher(null)"
      >
        <UIcon
          name="i-lucide-rotate-ccw"
          class="size-4"
        />
      </button>
      <button
        v-if="!narrow"
        type="button"
        class="inline-flex size-8 items-center justify-center text-eldra-text-faint hover:text-eldra-text-strong"
        aria-label="Minimize Chat"
        @click="chat.setMinimized(true)"
      >
        <UIcon
          name="i-lucide-minus"
          class="size-4"
        />
      </button>
      <button
        type="button"
        class="inline-flex size-8 items-center justify-center text-eldra-text-faint hover:text-eldra-text-strong"
        aria-label="Close Chat"
        @click="chat.setOpen(false)"
      >
        <UIcon
          name="i-lucide-x"
          class="size-4"
        />
      </button>
    </header>
    <div class="min-h-0 flex-1">
      <ChatPanel :narrow="narrow" />
    </div>
    <div
      v-if="!narrow"
      class="absolute bottom-0 right-0 size-4 cursor-nwse-resize touch-none border-b-2 border-r-2 border-eldra-accent/55"
      aria-hidden="true"
      data-chat-resize
      @pointerdown="startDrag($event, 'resize')"
    />
  </section>
</template>
