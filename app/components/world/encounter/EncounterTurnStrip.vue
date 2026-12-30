<script setup lang="ts">
// The Player's compact turn-order strip along the top of the map: the
// authoritative round, who is acting now, and who is up next -- in place of the
// large floating roster. Presentation only.
//
// Everything shown comes from `buildTurnStripModel(view)` over the per-viewer
// projection the server already filtered (hidden combatants never reach it).
// Nothing here sorts, advances or computes a turn or round. It adds NO realtime
// stream: it attaches to the shared tracker, which the map page's one World
// stream already feeds.
//
// Inspect = select the combatant's token with the map's existing selection
// (camera untouched). Locate = the existing focus flow, only when asked.
// Own-character initiative entry lives in a small anchored panel, using the same
// tracker commands (and the same server authorization) as the roster did.
import type { EncounterTracker } from '~/composables/useEncounterTracker'
import { buildTurnStripModel, type StripEntry } from '~/lib/encounters/turn-strip'

const props = defineProps<{
  tracker: EncounterTracker
  // The map the page is showing; Locate is offered only for this encounter's map.
  mapId: string
  selectedTokenId?: string
}>()

const emit = defineEmits<{
  inspect: [entry: StripEntry]
  'locate-token': [tokenId: string]
  'open-sheet': [characterId: string, name: string]
  'open-statblock': [tokenId: string, name: string]
  close: []
}>()

const t = props.tracker
onMounted(() => t.attach())
onBeforeUnmount(() => t.detach())

const view = computed(() => t.view.value)
const model = computed(() => (view.value ? buildTurnStripModel(view.value) : null))

// The one live region: it carries a single short PUBLIC sentence, so a roster
// reshuffle or a hidden turn never re-announces the whole table.
const announcement = computed(() => model.value?.announcement ?? '')

// ---- Upcoming scroller ------------------------------------------------------
const scroller = ref<HTMLElement | null>(null)
const canScrollBack = ref(false)
const canScrollForward = ref(false)
function measure() {
  const el = scroller.value
  if (!el) return
  canScrollBack.value = el.scrollLeft > 1
  canScrollForward.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}
function scrollBy(direction: -1 | 1) {
  const el = scroller.value
  if (!el) return
  el.scrollBy({ left: direction * Math.max(80, el.clientWidth * 0.7), behavior: 'auto' })
}
let observer: ResizeObserver | null = null
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && scroller.value) {
    observer = new ResizeObserver(measure)
    observer.observe(scroller.value as unknown as Element)
  }
  void nextTick(measure)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => model.value?.items.length, () => { void nextTick(measure) })
watch(scroller, (el) => {
  if (el && observer) observer.observe(el as unknown as Element)
  void nextTick(measure)
})

// ---- Per-combatant actions (a small menu: never hover- or right-click-only) ---
const openFor = ref('')
function hasActions(entry: StripEntry) {
  return canLocate(entry) || entry.canOpenSheet || entry.canOpenStatBlock
}
function toggleActions(entry: StripEntry) {
  openFor.value = openFor.value === entry.combatantId || !hasActions(entry) ? '' : entry.combatantId
}
const actionEntry = computed(() => {
  const m = model.value
  if (!m || !openFor.value) return null
  if (m.current?.combatantId === openFor.value) return m.current
  for (const item of m.items) if (item.type === 'combatant' && item.entry.combatantId === openFor.value) return item.entry
  return null
})
// A combatant that left the visible set closes its menu.
watch(actionEntry, (entry) => { if (!entry) openFor.value = '' })

const sameMap = computed(() => (view.value?.mapId ? view.value.mapId === props.mapId : true))
// A Player's view carries no `mapId`; Locate's own check (the visible-token list)
// is the authority, so it is offered whenever the server says the token is locatable.
function canLocate(entry: StripEntry) { return entry.locatable && Boolean(entry.tokenId) && sameMap.value }

// Inspect never moves the camera. The actions menu (Locate, sheet) opens with it, so
// they stay reachable by touch and keyboard, not only by hover or right-click.
function inspect(entry: StripEntry) {
  emit('inspect', entry)
}
function pick(entry: StripEntry) {
  inspect(entry)
  toggleActions(entry)
}
function locate(entry: StripEntry) {
  openFor.value = ''
  emit('locate-token', entry.tokenId)
}
function openSheet(entry: StripEntry) {
  openFor.value = ''
  if (entry.kind === 'enemy') emit('open-statblock', entry.tokenId, entry.name)
  else emit('open-sheet', entry.characterId, entry.name)
}
const root = ref<HTMLElement | null>(null)
function onDocumentPointerDown(event: PointerEvent) {
  if (!openFor.value) return
  const target = event.target as Node | null
  if (target && root.value?.contains(target)) return
  openFor.value = ''
}
onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))
function onMenuKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    openFor.value = ''
    initiativeOpen.value = false
  }
}

// ---- Own initiative ---------------------------------------------------------
const initiativeOpen = ref(false)
const draft = reactive<Record<string, string>>({})
function commit(entry: StripEntry) {
  const raw = (draft[entry.combatantId] ?? '').trim()
  Reflect.deleteProperty(draft, entry.combatantId)
  if (raw === '') return
  const value = Number(raw)
  if (!Number.isFinite(value)) return
  void t.command({ type: 'set-initiative', combatantId: entry.combatantId, initiative: value }, 'Set initiative')
}
// Preparing with something to enter: the panel opens by itself ONCE per encounter
// (a prompt, not a gate); afterwards the button toggles it.
const autoOpened = ref('')
watch(() => [view.value?.id, model.value?.state, model.value?.ownInitiative.length] as const, ([id, state, own]) => {
  if (id && state === 'preparing' && own && autoOpened.value !== id) {
    autoOpened.value = id
    initiativeOpen.value = true
  }
  if (!own) initiativeOpen.value = false
}, { immediate: true })

function initial(name: string) {
  return (name.trim()[0] ?? '?').toUpperCase()
}
</script>

<template>
  <section
    v-if="model && view"
    ref="root"
    class="pointer-events-none relative flex w-fit min-w-0 flex-wrap items-start gap-x-3 gap-y-2 text-sm text-eldra-text sm:flex-nowrap sm:items-center"
    :aria-label="`Turn order: ${model.title}`"
    data-testid="turn-strip"
    :data-state="model.state"
    @keydown="onMenuKey"
  >
    <!-- Header row: round, current actor, controls. On a narrow screen this is the
         first row and the upcoming turns wrap below; from `sm` up the wrapper vanishes
         (display: contents) and everything shares one row. The strip itself has no
         enclosing panel: only the pieces below are hit-testable, so the map stays live
         in the gaps. -->
    <div class="flex min-w-0 flex-1 items-center gap-3 max-sm:w-full sm:contents">
    <!-- Round badge (always visible) -------------------------------------------- -->
    <div class="pointer-events-auto flex shrink-0 flex-col items-center rounded-full border border-eldra-accent/45 bg-black/60 px-3 py-1 leading-tight shadow-[0_2px_10px_rgba(0,0,0,0.35)] backdrop-blur-sm" data-testid="turn-strip-round">
      <span class="text-[0.6rem] uppercase tracking-[0.2em] text-eldra-text-muted">{{ model.state === 'preparing' ? 'Preparing' : model.state === 'ended' ? 'Ended' : model.state === 'paused' ? 'Paused' : 'Turn order' }}</span>
      <span class="text-sm font-semibold text-eldra-text-strong" data-testid="turn-strip-round-label">{{ model.roundLabel }}</span>
      <span v-if="t.stale.value" class="text-[0.6rem] uppercase leading-tight tracking-wider text-amber-200" data-testid="turn-strip-stale" role="status">Reconnecting…</span>
    </div>

    <!-- Current actor: the visual anchor ----------------------------------------- -->
    <div v-if="model.current" class="flex min-w-0 shrink-0 items-center gap-2 max-sm:shrink" data-testid="turn-strip-current" :data-combatant="model.current.combatantId">
      <button
        type="button"
        class="pointer-events-auto relative size-16 shrink-0 overflow-hidden rounded-full border-[3px] border-eldra-accent bg-eldra-panel shadow-[0_0_0_2px_rgba(0,0,0,0.45),0_4px_14px_rgba(0,0,0,0.5)] outline-none focus-visible:ring-2 focus-visible:ring-eldra-text-strong focus-visible:ring-offset-2 focus-visible:ring-offset-black max-sm:size-14 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        :aria-label="`Inspect ${model.current.name}`"
        aria-current="step"
        data-testid="turn-strip-current-portrait"
        @click="pick(model.current)"
      >
        <img v-if="model.current.portraitUrl" :src="model.current.portraitUrl" alt="" class="size-full object-cover">
        <span v-else class="flex size-full items-center justify-center text-2xl font-semibold text-eldra-accent" aria-hidden="true">{{ initial(model.current.name) }}</span>
      </button>
      <span class="pointer-events-auto flex min-w-0 items-center gap-1 rounded-r-full bg-gradient-to-r from-black/70 via-black/55 to-transparent py-1 pl-2 pr-3">
        <span class="min-w-0">
          <span class="block max-w-[11rem] truncate text-base font-semibold leading-tight text-eldra-text-strong [text-shadow:0_1px_3px_rgba(0,0,0,0.9)] max-sm:max-w-[6rem]" :title="model.current.name" data-testid="turn-strip-current-name">{{ model.current.name }}</span>
          <span class="block whitespace-nowrap text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.16em] text-eldra-accent max-sm:text-[0.6rem] max-sm:tracking-[0.08em] [text-shadow:0_1px_3px_rgba(0,0,0,0.9)]">▶ {{ model.state === 'paused' ? 'Paused' : 'Acting now' }}</span>
        </span>
        <button
          type="button"
          class="grid size-8 shrink-0 place-items-center rounded-full text-eldra-text-muted outline-none hover:bg-black/30 hover:text-eldra-text focus-visible:ring-2 focus-visible:ring-eldra-accent pointer-coarse:size-11"
          :aria-label="`Actions for ${model.current.name}`"
          :aria-expanded="openFor === model.current.combatantId"
          data-testid="turn-strip-actions-button"
          @click="toggleActions(model.current)"
        >
          ⋯
        </button>
      </span>
    </div>
    <div v-else-if="model.state === 'resolving'" class="pointer-events-auto flex min-w-0 shrink-0 items-center rounded-full max-sm:shrink border border-eldra-accent/30 bg-black/60 px-4 py-2 backdrop-blur-sm" data-testid="turn-strip-resolving" role="status">
      <span class="min-w-0 truncate font-semibold text-eldra-text-strong">GM resolving actions</span>
    </div>
    <div v-else-if="model.state === 'ended'" class="pointer-events-auto flex min-w-0 shrink-0 items-center rounded-full border border-eldra-accent/30 bg-black/60 px-4 py-2 text-eldra-text-muted backdrop-blur-sm" data-testid="turn-strip-ended">
      Encounter ended
    </div>
    <div v-else-if="model.state === 'preparing'" class="pointer-events-auto flex min-w-0 shrink-0 items-center rounded-full max-sm:shrink border border-eldra-accent/30 bg-black/60 px-4 py-2 text-eldra-text-muted backdrop-blur-sm" data-testid="turn-strip-preparing">
      <span class="min-w-0 max-w-[12rem] truncate">{{ model.waiting ? `${model.waiting} waiting for initiative` : 'Waiting for the GM to start' }}</span>
    </div>
    <div v-else-if="model.state === 'paused'" class="pointer-events-auto flex min-w-0 shrink-0 items-center rounded-full border border-eldra-accent/30 bg-black/60 px-4 py-2 text-eldra-text-muted backdrop-blur-sm" data-testid="turn-strip-paused">
      Paused
    </div>

    <!-- Own initiative + close (secondary) --------------------------------------- -->
    <div class="pointer-events-auto flex shrink-0 items-center gap-1 rounded-full bg-black/50 px-1 backdrop-blur-sm max-sm:ml-auto sm:order-last">
      <span v-if="t.lastRoll.value" class="px-1 text-xs font-semibold text-eldra-text-strong" role="status" data-testid="turn-strip-last-roll">Rolled {{ t.lastRoll.value.total }}</span>
      <button
        v-if="model.ownInitiative.length"
        type="button"
        class="eldra-button min-h-8 rounded-full px-3 text-xs font-semibold pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        :aria-expanded="initiativeOpen"
        data-testid="turn-strip-initiative-toggle"
        @click="initiativeOpen = !initiativeOpen"
      >
        Initiative
      </button>
      <button
        type="button"
        class="grid size-8 place-items-center rounded-full text-eldra-text-muted outline-none hover:text-eldra-text focus-visible:ring-2 focus-visible:ring-eldra-accent pointer-coarse:size-11"
        aria-label="Hide turn order"
        data-testid="turn-strip-close"
        @click="emit('close')"
      >
        ✕
      </button>
    </div>

    </div>

    <!-- Upcoming: smaller portrait-led entries (bounded, scrollable) ---------------- -->
    <div v-if="model.items.length" class="flex min-w-0 shrink items-center gap-1 max-sm:basis-full" data-testid="turn-strip-upcoming">
      <button
        v-if="canScrollBack"
        type="button"
        class="pointer-events-auto grid size-8 shrink-0 place-items-center rounded-full bg-black/55 outline-none hover:text-eldra-accent focus-visible:ring-2 focus-visible:ring-eldra-accent pointer-coarse:size-11"
        aria-label="Scroll turn order back"
        data-testid="turn-strip-scroll-back"
        @click="scrollBy(-1)"
      >
        ‹
      </button>
      <ol ref="scroller" class="pointer-events-auto flex min-w-0 items-start gap-2.5 overflow-x-auto px-1 py-1" :aria-label="model.sequenced ? 'Upcoming turns' : 'Turn order'" @scroll.passive="measure">
        <template v-for="item in model.items" :key="item.type === 'boundary' ? 'boundary' : item.entry.combatantId">
          <li v-if="item.type === 'boundary'" class="shrink-0 self-stretch border-l border-dashed border-eldra-accent/60 pl-2 text-[0.6rem] uppercase leading-tight tracking-wider text-eldra-text-muted [text-shadow:0_1px_3px_rgba(0,0,0,0.9)]" data-testid="turn-strip-boundary">
            <span class="flex h-full items-center">{{ item.label }}</span>
          </li>
          <li v-else class="shrink-0" data-testid="turn-strip-item" :data-combatant="item.entry.combatantId">
            <button
              type="button"
              class="group flex w-14 flex-col items-center gap-0.5 rounded-md outline-none pointer-coarse:min-h-11 pointer-coarse:min-w-11 max-sm:w-11"
              :aria-label="`Inspect ${item.entry.name}`"
              data-testid="turn-strip-item-button"
              :aria-expanded="openFor === item.entry.combatantId"
              @click="pick(item.entry)"
            >
              <span class="size-11 shrink-0 overflow-hidden rounded-full border-2 border-eldra-accent/55 bg-eldra-panel shadow-[0_2px_8px_rgba(0,0,0,0.5)] group-hover:border-eldra-accent group-focus-visible:border-eldra-text-strong group-focus-visible:ring-2 group-focus-visible:ring-eldra-accent max-sm:size-10">
                <img v-if="item.entry.portraitUrl" :src="item.entry.portraitUrl" alt="" class="size-full object-cover">
                <span v-else class="flex size-full items-center justify-center text-base font-semibold text-eldra-accent" aria-hidden="true">{{ initial(item.entry.name) }}</span>
              </span>
              <span class="block w-full truncate rounded bg-black/45 px-1 text-center text-[0.65rem] font-medium leading-tight text-eldra-text-strong [text-shadow:0_1px_3px_rgba(0,0,0,0.95)] max-sm:hidden" :title="item.entry.name">{{ item.entry.name }}</span>
            </button>
          </li>
        </template>
      </ol>
      <button
        v-if="canScrollForward"
        type="button"
        class="pointer-events-auto grid size-8 shrink-0 place-items-center rounded-full bg-black/55 outline-none hover:text-eldra-accent focus-visible:ring-2 focus-visible:ring-eldra-accent pointer-coarse:size-11"
        aria-label="Scroll turn order forward"
        data-testid="turn-strip-scroll-forward"
        @click="scrollBy(1)"
      >
        ›
      </button>
    </div>

    <!-- Anchored: per-combatant actions ------------------------------------------ -->
    <div
      v-if="actionEntry"
      class="eldra-ornate-panel eldra-glass-surface pointer-events-auto absolute left-2 top-full z-10 mt-1 flex min-w-[12rem] flex-col gap-1 rounded-none border p-2"
      role="group"
      :aria-label="`Actions for ${actionEntry.name}`"
      data-testid="turn-strip-menu"
    >
      <span class="truncate px-1 font-semibold text-eldra-text-strong">{{ actionEntry.name }}</span>
            <button v-if="canLocate(actionEntry)" type="button" class="min-h-10 px-2 text-left hover:bg-eldra-accent/12 focus-visible:ring-2 focus-visible:ring-eldra-accent pointer-coarse:min-h-11" data-testid="turn-strip-menu-locate" @click="locate(actionEntry)">Locate on map</button>
      <button v-if="actionEntry.canOpenSheet || actionEntry.canOpenStatBlock" type="button" class="min-h-10 px-2 text-left hover:bg-eldra-accent/12 focus-visible:ring-2 focus-visible:ring-eldra-accent pointer-coarse:min-h-11" data-testid="turn-strip-menu-sheet" @click="openSheet(actionEntry)">{{ actionEntry.kind === 'enemy' ? 'Open stat block' : 'Open sheet' }}</button>
    </div>

    <!-- Anchored: own initiative --------------------------------------------------- -->
    <div
      v-if="initiativeOpen && model.ownInitiative.length"
      class="eldra-ornate-panel eldra-glass-surface pointer-events-auto absolute right-2 top-full z-10 mt-1 w-[min(22rem,calc(100vw-2rem))] rounded-none border p-2"
      role="group"
      aria-label="Your initiative"
      data-testid="turn-strip-initiative"
    >
      <p v-if="t.error.value" class="mb-1 border border-red-500/30 bg-red-500/10 p-1.5 text-xs text-red-200" role="alert" data-testid="turn-strip-error">
        {{ t.error.value }}
        <button v-if="t.retryable.value" type="button" class="ml-1 underline" @click="t.retry()">Retry</button>
      </p>
      <p v-if="!model.rollingAvailable" class="mb-1 text-xs text-eldra-text-muted" data-testid="turn-strip-no-rolling">
        This World's rules do not define initiative, so rolling is unavailable. Enter it by hand.
      </p>
      <ul class="space-y-1">
        <li v-for="entry in model.ownInitiative" :key="entry.combatantId" class="flex items-center gap-2" data-testid="turn-strip-initiative-row" :data-combatant="entry.combatantId">
          <span class="min-w-0 flex-1 truncate font-semibold text-eldra-text-strong">{{ entry.name }}</span>
          <input
            :value="draft[entry.combatantId] ?? ''"
            type="number"
            inputmode="numeric"
            placeholder="—"
            class="min-h-10 w-16 pointer-coarse:min-h-11 rounded-none border border-eldra-accent/24 bg-eldra-panel px-1 text-center tabular-nums"
            :aria-label="`Initiative for ${entry.name}`"
            @input="draft[entry.combatantId] = ($event.target as HTMLInputElement).value"
            @keydown.enter.prevent="commit(entry)"
            @blur="commit(entry)"
          >
          <button v-if="model.rollingAvailable" type="button" class="eldra-button min-h-10 rounded-none px-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11" :disabled="t.pending.value" :aria-label="`Roll initiative for ${entry.name}`" data-testid="turn-strip-roll" @click="t.rollInitiative(entry.combatantId, 'private')">
            Roll
          </button>
        </li>
      </ul>
      <p v-if="t.lastRoll.value" class="mt-1 text-xs text-eldra-text-muted" role="status">Rolled {{ t.lastRoll.value.total }}.</p>
    </div>

    <span class="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="turn-strip-announcement">{{ announcement }}</span>
  </section>
</template>
