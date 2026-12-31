<script setup lang="ts">
// CharacterSheetRollRail -- Character Sheet Roll Tray, full redesign pass.
//
// Supersedes the two prior corrective rounds' approach of teaching
// WorldRollTray.vue a `variant`/`inline` prop and squeezing its EXISTING
// floating body into a narrow rail shape. That approach kept failing because
// it moved/resized the floating Tray's body instead of designing a body FOR
// a vertical rail -- this component is that from-scratch design. WorldRollTray.vue
// itself is reverted to its pristine, floating-only form (no `variant` prop
// at all); AdminRollSandbox.vue mounts that, unchanged and unaffected by
// anything in this file.
//
// SHELL: copied directly from CreationStageRail.vue's own `variant="rail"`
// markup -- same outer placeholder (`h-full shrink-0`, width-transitioning),
// same inner `absolute inset-y-0 left-0` nav (border/bg/blur), same `h-12`
// header toggle button, same token colors (`text-eldra-text-soft/strong/
// faint`, `border-eldra-accent/NN`). `CreationStageRail.vue` itself is left
// untouched: its `CreationStage[]` data model doesn't fit a roll feed, and
// there is no way to visually re-verify a shared-shell refactor's effect on
// the Creator in this environment, so copying the real classes into this
// independent component is preferred over extracting a shared shell and
// risking a working, unrelated surface with no way to confirm it still
// looks right. The one width this component does NOT copy from Stages is
// the EXPANDED width: Stages' `w-56` was sized for short text labels, not
// roll history (names, dice breakdowns, totals) -- `w-80` below is sized for
// THIS content, per this task's own "the expanded width does not have to
// match the Creator's if the Roll Tray's needs require more room."
//
// BODY: entirely new, not WorldRollTray.vue's floating body moved into a
// narrower box. Content hierarchy, top to bottom: persistent header (identity
// + collapse control, always visible); Private/Table (the `header-actions`
// slot) directly under it, visible whenever the rail is expanded; the
// reserved `dice-stage` slot; the manual dice rack (unchanged --
// WorldManualDiceRack.vue is already width-agnostic via `flex-wrap`, not
// Tray-specific markup); then the one scrolling region, `min-h-0 flex-1
// overflow-y-auto`, holding the history feed built from
// CharacterSheetRollRailEntry.vue (a redesigned row, not WorldRollTrayEntry.vue
// reused -- see that file's own header) plus Load More/error states. Only the
// history region scrolls; the header and Private/Table stay in view the whole
// time, per this task's own "header and controls stay visible while browsing
// a long history."
//
// STATIONARY / FULL HEIGHT: this component itself only ever declares `h-full`
// on its own root -- NOT `position: sticky`. The previous round's `sticky
// top-0` was the actual bug this round's own task names ("the existing tray
// scrolled away"): sticky can only hold an element within its own containing
// block's box, and that containing block (sheet-v2.vue's own flex row) was
// itself only as tall as one viewport -- once a sheet's content scrolled past
// that one screen's worth of height, the whole row (rail included) had
// already scrolled out, so the "sticky" rail scrolled away on every sheet
// taller than one screen. The actual fix is structural, in sheet-v2.vue: move
// scroll ownership down to the sheet's own content column (matching
// create-v2.vue's `relative z-10 flex h-full min-w-0` row, which never scrolls
// as a block -- only its `flex-1 overflow-y-auto` content column does), so
// this rail's row is simply never inside anything that scrolls, and `h-full`
// via the row's default stretch is all it needs. See sheet-v2.vue's own
// comment at its outer flex row for the full ancestor chain.
//
// ROLL STATE: holds none. Every prop here is `useWorldRolls()` state
// sheet-v2.vue already owns, passed straight through -- identical contract
// to what WorldRollTray.vue's `rolls`/`pending`/`error`/`historyPending`/
// `historyError`/`hasMore`/`emptyMessage` props and `load-more`/
// `roll-manual-die` events already were, so sheet-v2.vue's own roll-handling
// code (`loadMoreRolls`, `rollManualDie`, `rollVisibility`) needed no changes
// beyond swapping which component it mounts.

import ChatPanel from '~/components/chat/ChatPanel.vue'
import CharacterSheetRollRailEntry from '~/components/characters/CharacterSheetRollRailEntry.vue'
import WorldManualDiceRack from '~/components/world/WorldManualDiceRack.vue'
import { isShortTouchLandscape } from '~/composables/usePhoneLayout'
import CharacterSheetBottomSheet from '~/components/characters/CharacterSheetBottomSheet.vue'
import type { ManualDieOption } from '~/lib/rolls/requests'
import type { RollEventRecord } from '~/lib/rolls/types'

const props = withDefaults(defineProps<{
  rolls?: readonly RollEventRecord[]
  pending?: boolean
  error?: string
  historyPending?: boolean
  historyError?: string
  hasMore?: boolean
  defaultCollapsed?: boolean
  emptyMessage?: string
}>(), {
  rolls: () => [],
  pending: false,
  error: '',
  historyPending: false,
  historyError: '',
  hasMore: false,
  defaultCollapsed: false,
  emptyMessage: 'No rolls yet. Click an ability, saving throw, or skill to roll it.'
})

const emit = defineEmits<{
  'load-more': []
  'roll-manual-die': [ManualDieOption]
  // Roll Tray "Clear History" pass. CLIENT-SIDE VIEW ONLY -- this
  // component has no idea whether the caller's `clearHistory` deletes
  // anything server-side or just empties a local ref (today, the latter
  // -- see useWorldRolls.ts's own `clearHistory` header); it only emits
  // the player's intent, same "emit a domain payload, let the page
  // decide" shape every other event here already uses.
  'clear-history': []
}>()

const collapsed = ref(props.defaultCollapsed)

const latestRoll = computed(() => props.rolls[0] ?? null)

// Rolls / Chat. Which tab shows is the shared "Chat is open" state, so an
// open Chat carries on in the floating window after leaving the sheet, and
// one already open arrives here as the Chat tab. Narrow screens show Chat in
// its own full-height panel (ChatHost) instead of inside this rail.
const chat = useWorldChat()
const embedded = useState<boolean>('eldra-chat-embedded', () => false)
const narrow = ref(false)
const mounted = ref(false)
const chatTab = computed(() => mounted.value && chat.state.value.open && !chat.state.value.minimized)

let narrowQuery: MediaQueryList | null = null
function onNarrowChange() {
  narrow.value = Boolean(narrowQuery?.matches)
  // Mobile pass: on a phone the tray is a bar under the sheet that opens as a
  // bottom sheet, so it always starts closed rather than covering the sheet.
  if (narrow.value) collapsed.value = true
}

onMounted(() => {
  mounted.value = true
  embedded.value = true
  narrowQuery = window.matchMedia('(max-width: 767px)')
  narrowQuery.addEventListener('change', onNarrowChange)
  onNarrowChange()
  // A phone held sideways shows this rail as the desktop column: it starts
  // collapsed there so the sheet keeps the short screen's width.
  if (isShortTouchLandscape()) collapsed.value = true
})
onBeforeUnmount(() => {
  embedded.value = false
  narrowQuery?.removeEventListener('change', onNarrowChange)
})

watch(chatTab, (isChat) => {
  // On a phone Chat has its own full-height panel; opening it never opens the tray.
  if (isChat && !narrow.value) collapsed.value = false
}, { immediate: true })

function toggleCollapsed() {
  collapsed.value = !collapsed.value
  // A collapsed rail is not showing Chat.
  if (collapsed.value && chatTab.value && !narrow.value) chat.setOpen(false)
}

// Phone tray: focus moves into it on open and back to the bar on close --
// only after the tray was actually shown, so the initial "start closed" on a
// phone never pulls focus to the bar on page load.
const rollBar = ref<HTMLButtonElement | null>(null)
const trayNav = ref<HTMLElement | null>(null)
let trayShown = false
watch(collapsed, async (isCollapsed, wasCollapsed) => {
  if (!narrow.value || isCollapsed === wasCollapsed) return
  if (isCollapsed && !trayShown) return
  trayShown = !isCollapsed
  await nextTick()
  if (isCollapsed) rollBar.value?.focus({ preventScroll: true })
  else trayNav.value?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
})

function onTrayKeydown(event: KeyboardEvent) {
  if (!narrow.value || event.key !== 'Escape' || collapsed.value) return
  event.preventDefault()
  event.stopPropagation()
  collapsed.value = true
}

function openChat() {
  collapsed.value = false
  chat.setOpen(true)
}
</script>

<template>
  <!-- Phone (mobile pass): a bar beneath the sheet (CharacterSheetView reverses
       its row into a column below `md`) showing the latest result; the full tray
       -- the same nav below, unchanged -- opens in a bottom sheet. Before the
       breakpoint is known the rail is hidden on phones, so the desktop column
       never flashes there. Wider screens render exactly what they did. -->
  <div
    :class="narrow
      ? 'w-full shrink-0'
      : ['relative z-40 h-full shrink-0 transition-[width] duration-200 motion-reduce:transition-none max-md:hidden', collapsed ? 'w-14' : 'w-80']"
  >
    <button
      v-if="narrow"
      ref="rollBar"
      type="button"
      class="eldra-phone-opaque flex h-12 w-full items-center gap-3 border-t border-eldra-accent/20 bg-eldra-ink/80 px-3 text-left text-eldra-text-soft backdrop-blur-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright"
      :aria-expanded="!collapsed"
      :aria-label="latestRoll ? `Open Roll Tray. Latest roll: ${latestRoll.label}, ${latestRoll.total}` : 'Open Roll Tray'"
      data-roll-bar
      @click="collapsed = false"
    >
      <UIcon
        name="i-lucide-dices"
        class="size-5 shrink-0"
      />
      <span class="shrink-0 text-xs font-semibold uppercase tracking-[0.16em]">Rolls</span>
      <span
        v-if="pending"
        class="min-w-0 flex-1 truncate text-sm text-eldra-text-faint"
      >Rolling…</span>
      <span
        v-else-if="error"
        class="min-w-0 flex-1 truncate text-sm text-red-200"
      >Roll failed</span>
      <span
        v-else-if="latestRoll"
        class="min-w-0 flex-1 truncate text-sm text-eldra-text-strong"
      >{{ latestRoll.label }}</span>
      <span
        v-else
        class="min-w-0 flex-1 truncate text-sm text-eldra-text-faint"
      >No rolls yet</span>
      <span
        v-if="latestRoll && !pending"
        class="shrink-0 font-mono text-lg font-semibold tabular-nums text-eldra-text-strong"
        data-roll-bar-total
      >{{ latestRoll.total }}</span>
      <UIcon
        name="i-lucide-chevron-up"
        class="size-4 shrink-0"
      />
    </button>

    <component
      :is="narrow ? CharacterSheetBottomSheet : 'div'"
      v-bind="narrow ? { open: !collapsed, label: 'Roll Tray' } : { class: 'contents' }"
      @close="collapsed = true"
    >
    <nav
      ref="trayNav"
      aria-label="Roll Tray"
      class="eldra-roll-rail eldra-phone-opaque flex flex-col border-eldra-accent/20 bg-eldra-ink/80 backdrop-blur-md"
      :class="narrow
        ? 'relative h-full w-full bg-eldra-ink/95'
        : ['absolute inset-y-0 left-0 h-full border-r transition-[width] duration-200 motion-reduce:transition-none', collapsed ? 'w-14' : 'w-80']"
      @keydown="onTrayKeydown"
    >
      <button
        type="button"
        class="flex h-12 w-full shrink-0 items-center gap-3 border-b border-eldra-accent/20 px-3.5 text-eldra-text-soft transition hover:text-eldra-text-strong focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-eldra-accent/65"
        :aria-expanded="!collapsed"
        :aria-label="collapsed ? 'Expand Roll Tray' : 'Collapse Roll Tray'"
        title="Roll Tray"
        @click="toggleCollapsed"
      >
        <UIcon
          name="i-lucide-dices"
          class="size-5 shrink-0"
        />
        <span
          v-if="!collapsed"
          class="truncate text-xs font-semibold uppercase tracking-[0.16em]"
        >Roll Tray</span>
      </button>

      <!-- Collapsed: icon rail, same narrow treatment Stages' own
           collapsed stage buttons use. The latest total survives collapse
           as before; the manual dice (Roll Tray collapse-with-dice pass)
           now do too, via WorldManualDiceRack's own `compact` layout --
           same component/shapes/roll contract the expanded rack already
           uses, so a player can roll a d20 with BOTH the left nav and
           this rail collapsed, never forced to expand the Tray just to
           throw a die. `mt-auto` anchors the dice group to the BOTTOM of
           this column (the latest-roll total stays at the top) -- "the
           dice start from the bottom up" this task asked for. -->
      <div
        v-if="collapsed"
        class="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-2"
      >
        <button
          type="button"
          class="relative inline-flex size-10 shrink-0 items-center justify-center text-eldra-text-soft hover:text-eldra-text-strong"
          :aria-label="chat.unread.value ? `Open Chat, ${chat.unread.value} unread` : 'Open Chat'"
          title="Chat"
          @click="openChat"
        >
          <UIcon
            name="i-lucide-message-circle"
            class="size-5"
          />
          <span
            v-if="chat.unread.value"
            class="absolute right-0 top-0 rounded-full bg-eldra-accent px-1 text-[0.6rem] font-semibold text-eldra-ink"
          >{{ chat.unread.value > 99 ? '99+' : chat.unread.value }}</span>
        </button>

        <span
          v-if="latestRoll"
          class="font-mono text-xs font-semibold tabular-nums text-eldra-text-strong"
          :title="`Latest roll: ${latestRoll.total}`"
        >{{ latestRoll.total }}</span>

        <WorldManualDiceRack
          compact
          :disabled="pending"
          class="mt-auto"
          @roll="emit('roll-manual-die', $event)"
        />
      </div>

      <template v-else>
        <div
          class="grid shrink-0 grid-cols-2 border-b border-eldra-accent/20 text-xs font-semibold uppercase tracking-[0.14em]"
          role="tablist"
          aria-label="Rolls or Chat"
        >
          <button
            type="button"
            role="tab"
            class="py-2 transition"
            :class="chatTab ? 'text-eldra-text-faint hover:text-eldra-text-soft' : 'eldra-well text-eldra-text-strong'"
            :aria-selected="!chatTab"
            @click="chat.setOpen(false)"
          >
            Rolls
          </button>
          <button
            type="button"
            role="tab"
            class="py-2 transition"
            :class="chatTab ? 'eldra-well text-eldra-text-strong' : 'text-eldra-text-faint hover:text-eldra-text-soft'"
            :aria-selected="chatTab"
            @click="openChat"
          >
            Chat
            <span
              v-if="chat.unread.value"
              class="ml-1 rounded-full bg-eldra-accent px-1.5 text-[0.6rem] text-eldra-ink"
            >{{ chat.unread.value > 99 ? '99+' : chat.unread.value }}</span>
          </button>
        </div>
      </template>

      <div
        v-if="!collapsed && chatTab && !narrow"
        class="min-h-0 flex-1"
      >
        <ChatPanel />
      </div>

      <template v-if="!collapsed && (!chatTab || narrow)">
        <!-- Private/Table -- stays visible directly under the header,
             never nested inside the scrolling history region below. -->
        <div
          v-if="$slots['header-actions']"
          class="flex shrink-0 items-center gap-2 border-b border-eldra-accent/20 px-3 py-2"
        >
          <slot name="header-actions" />
        </div>

        <!-- Reserved for a future 3D dice presentation. Empty today. -->
        <slot name="dice-stage" />

        <div class="shrink-0 border-b border-eldra-accent/20 px-3 py-2">
          <WorldManualDiceRack
            :disabled="pending"
            @roll="emit('roll-manual-die', $event)"
          />
        </div>

        <!-- The ONE scrolling region. Header and Private/Table above never
             move while this scrolls. -->
        <div class="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
          <p
            v-if="error"
            class="mb-2 border border-red-500/20 bg-red-500/10 p-2.5 text-xs leading-5 text-red-200"
          >
            {{ error }}
          </p>

          <div
            v-if="pending"
            class="mb-1.5 animate-pulse border border-dashed border-eldra-accent/24 p-2.5 text-xs text-eldra-text-faint"
          >
            Rolling…
          </div>

          <TransitionGroup
            v-if="rolls.length"
            tag="ul"
            class="grid gap-1.5"
            enter-from-class="opacity-0 -translate-y-2"
            enter-active-class="transition duration-200 ease-out"
            leave-to-class="opacity-0"
            leave-active-class="transition duration-150 ease-in"
            move-class="transition duration-200 ease-out"
          >
            <CharacterSheetRollRailEntry
              v-for="(roll, index) in rolls"
              :key="roll.id"
              :roll="roll"
              :is-latest="index === 0"
            />
          </TransitionGroup>

          <p
            v-else-if="!pending"
            class="border border-dashed border-eldra-accent/24 p-3 text-sm text-eldra-text-faint"
          >
            {{ emptyMessage }}
          </p>

          <div
            v-if="hasMore"
            class="mt-2 flex justify-center"
          >
            <button
              type="button"
              class="border border-eldra-accent/24 px-3 py-1.5 text-xs font-semibold text-eldra-text-strong transition disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="historyPending"
              @click="emit('load-more')"
            >
              {{ historyPending ? 'Loading…' : 'Load more' }}
            </button>
          </div>

          <p
            v-if="historyError"
            class="mt-2 border border-red-500/20 bg-red-500/10 p-2.5 text-xs leading-5 text-red-200"
          >
            {{ historyError }}
          </p>

          <!-- Clear History -- below Load More, per this task's own ask.
               Client-side view only (see this component's own
               `clear-history` emit header) -- nothing to confirm beyond
               what a page refresh already undoes, so no confirm dialog.
               Shown whenever there is something visible to clear. -->
          <div
            v-if="rolls.length"
            class="mt-2 flex justify-center"
          >
            <button
              type="button"
              class="border border-eldra-accent/24 px-3 py-1.5 text-xs font-semibold text-eldra-text-faint transition hover:text-eldra-text-soft"
              @click="emit('clear-history')"
            >
              Clear History
            </button>
          </div>
        </div>
      </template>
    </nav>
    </component>
  </div>
</template>
