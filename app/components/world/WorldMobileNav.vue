<script setup lang="ts">
// WorldMobileNav -- the World workspace's phone navigation (below `md`). One
// compact bar with the four places a Player moves between most: the World
// Map, My Character, Chat, and More (every other World section, the account
// and World switching, through the existing navigation drawer). Desktop never
// renders it (`md:hidden`); the sidebar is unchanged there.
//
// It owns no data of its own. Destinations come from lib/eldra/world-nav.ts
// (the same gated list the sidebar renders), the routing rules from
// lib/eldra/world-mobile-nav.ts, the character list from useMyCharacters and
// Chat from the existing useWorldChat state.
import type { WorldNavItem } from '~/lib/eldra/world-nav'
import { mapReturnDestination, mobileNavLocation, myCharacterDestination } from '~/lib/eldra/world-mobile-nav'

const props = defineProps<{
  worldId: string
  items: WorldNavItem[]
  // The interactive World Map is showing: My Character opens over it instead
  // of leaving it.
  isMapPage: boolean
  moreOpen: boolean
}>()

const emit = defineEmits<{
  'open-more': [opener: HTMLElement]
}>()

const route = useRoute()
const chat = useWorldChat()

const location = computed(() => mobileNavLocation(route.path, props.worldId, props.items))

// Written by the World Map page on every map route it shows.
const lastMapRoute = useState<string | null>('world-last-map-route', () => null)
const mapTo = computed(() => mapReturnDestination(props.worldId, lastMapRoute.value))

// ---- My Character -------------------------------------------------------------
// Over the map, the map page's own My Character flow runs (picker or the one
// sheet, in the shared window system, so a token, the Party rail and this tab
// all raise the same sheet). Elsewhere it goes to the sheet page, or to the
// roster when there is not exactly one character.
const myCharacterRequest = useState<{ nonce: number, x: number, y: number } | null>('world-map-my-character-request', () => null)
const mine = useMyCharacters(toRef(props, 'worldId'))
const resolving = ref(false)

async function openMyCharacter(event: MouseEvent) {
  if (props.isMapPage) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    myCharacterRequest.value = { nonce: (myCharacterRequest.value?.nonce ?? 0) + 1, x: rect.left, y: rect.top - 4 }
    return
  }
  if (resolving.value) return
  resolving.value = true
  const world = props.worldId
  try {
    const list = await mine.load()
    // Switched World (or left it) while the list was loading.
    if (world !== props.worldId) return
    const destination = myCharacterDestination(world, list ?? [])
    if (route.path === destination || route.path.startsWith(`${destination}-`) || route.path.startsWith(`${destination}/`)) return
    await navigateTo(destination)
  } finally {
    resolving.value = false
  }
}

// ---- Chat ---------------------------------------------------------------------
const chatReady = computed(() => chat.state.value.worldId === props.worldId && Boolean(chat.state.value.overview))
const chatOpen = computed(() => chatReady.value && chat.state.value.open)
const unread = computed(() => (chatReady.value ? chat.unread.value : 0))

function openChat() {
  if (chatReady.value) chat.setOpen(true)
}

// ---- More ---------------------------------------------------------------------
const moreLabel = computed(() => (location.value.place === 'more' && location.value.section ? location.value.section.label : 'More'))
const moreIcon = computed(() => (location.value.place === 'more' && location.value.section ? location.value.section.icon : 'i-lucide-menu'))

function openMore(event: MouseEvent) {
  emit('open-more', event.currentTarget as HTMLElement)
}

// ---- Presence and the on-screen keyboard -------------------------------------
// ChatHost drops its floating launcher while this bar offers Chat.
const present = useState<boolean>('eldra-mobile-nav-present', () => false)

// While the on-screen keyboard is up for a text field the bar steps aside, so
// it never rides above the keyboard over the field being typed in. "Up" is
// read from the visual viewport (it shrinks under a keyboard; the layout
// viewport does not), not from focus alone: Android's Back closes the keyboard
// but leaves the field focused, and the bar must come back then. Without
// visualViewport, focus alone decides.
const editing = ref(false)
const KEYBOARD_MIN_PX = 120

function isTextEntry(element: Element | null): boolean {
  if (!element) return false
  if ((element as HTMLElement).isContentEditable) return true
  if (element instanceof HTMLTextAreaElement) return true
  if (element instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(element.type)
  }
  return false
}

function keyboardShown(): boolean {
  const viewport = window.visualViewport
  if (!viewport) return true
  return window.innerHeight - viewport.height > KEYBOARD_MIN_PX
}

function updateEditing() {
  // focusout fires before focus lands on the next element.
  requestAnimationFrame(() => {
    editing.value = isTextEntry(document.activeElement) && keyboardShown()
  })
}

onMounted(() => {
  present.value = true
  document.addEventListener('focusin', updateEditing)
  document.addEventListener('focusout', updateEditing)
  window.visualViewport?.addEventListener('resize', updateEditing)
})

onBeforeUnmount(() => {
  present.value = false
  document.removeEventListener('focusin', updateEditing)
  document.removeEventListener('focusout', updateEditing)
  window.visualViewport?.removeEventListener('resize', updateEditing)
})

const tabClass = 'eldra-mobile-nav-tab relative flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[0.68rem] font-semibold tracking-[0.06em] text-eldra-text-dim transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright disabled:opacity-50'
const activeClass = 'is-active text-eldra-accent-text'
</script>

<template>
  <nav
    aria-label="World"
    class="eldra-mobile-nav eldra-glass-surface fixed inset-x-0 bottom-0 z-[65] border-t border-eldra-accent/24 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] motion-safe:transition-transform motion-safe:duration-200 md:hidden"
    :class="editing ? 'pointer-events-none translate-y-full' : ''"
    :aria-hidden="editing ? 'true' : undefined"
    :inert="editing"
    data-mobile-nav
  >
    <div class="grid h-14 grid-cols-4">
      <NuxtLink
        :to="mapTo"
        :class="[tabClass, location.place === 'map' ? activeClass : '']"
        :aria-current="location.place === 'map' ? 'page' : undefined"
        data-mobile-nav-tab="map"
      >
        <UIcon
          name="i-lucide-map"
          class="size-5"
        />
        <span class="max-w-full truncate">Map</span>
      </NuxtLink>

      <button
        type="button"
        :class="[tabClass, location.place === 'character' ? activeClass : '']"
        :aria-current="location.place === 'character' ? 'page' : undefined"
        :aria-busy="resolving ? 'true' : undefined"
        data-mobile-nav-tab="character"
        @click="openMyCharacter"
      >
        <UIcon
          :name="resolving ? 'i-lucide-loader-circle' : 'i-lucide-user-round'"
          class="size-5"
          :class="resolving ? 'motion-safe:animate-spin' : ''"
        />
        <span class="max-w-full truncate">My Character</span>
      </button>

      <button
        type="button"
        :class="[tabClass, chatOpen ? activeClass : '']"
        :disabled="!chatReady"
        :aria-expanded="chatOpen"
        :aria-label="unread ? `Chat, ${unread} unread` : 'Chat'"
        data-mobile-nav-tab="chat"
        @click="openChat"
      >
        <span class="relative">
          <UIcon
            name="i-lucide-message-circle"
            class="size-5"
          />
          <span
            v-if="unread"
            class="absolute -right-2.5 -top-1.5 min-w-4 rounded-full bg-eldra-accent px-1 text-center text-[0.6rem] leading-4 text-eldra-ink"
            data-mobile-nav-unread
          >{{ unread > 99 ? '99+' : unread }}</span>
        </span>
        <span class="max-w-full truncate">Chat</span>
      </button>

      <button
        type="button"
        :class="[tabClass, location.place === 'more' || moreOpen ? activeClass : '']"
        :aria-current="location.place === 'more' && location.section ? 'page' : undefined"
        aria-haspopup="dialog"
        :aria-expanded="moreOpen"
        :aria-label="location.place === 'more' && location.section ? `More (current section: ${location.section.label})` : 'More'"
        data-mobile-nav-tab="more"
        @click="openMore"
      >
        <UIcon
          :name="moreIcon"
          class="size-5"
        />
        <span class="max-w-full truncate">{{ moreLabel }}</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
/* The current place is marked by a gold bar along the tab's top edge as well
   as by colour, so the state never rests on colour alone. */
.eldra-mobile-nav-tab.is-active::before {
  content: '';
  position: absolute;
  top: 0;
  left: 22%;
  right: 22%;
  height: 2px;
  background: rgb(var(--eldra-accent-rgb) / 0.9);
}
</style>
