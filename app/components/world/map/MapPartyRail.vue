<script setup lang="ts">
// Party roster beside the map inspector. A click opens a character; a drag
// asks the page to place it. It never moves the camera.
import type { PartyContext, PartyMember } from '~/lib/eldra/map-token'

const props = defineProps<{
  contexts: PartyContext[]
  selectedKey: string
  members: PartyMember[]
  // entity ids with a token on the current map that this viewer can see.
  placedIds: string[]
  activeId: string
  // 'loading' before the first answer, 'error' when the last read failed (the
  // roster shown, if any, is the last one that loaded). Never mistaken for
  // "no Party".
  status?: 'loading' | 'ready' | 'error'
  // A manager with no active Campaign Party is told so (and where to make one)
  // instead of the rail silently not existing.
  isManager?: boolean
  campaignsHref?: string
}>()

const emit = defineEmits<{
  'select-context': [key: string]
  'open': [entityId: string]
  'drop': [payload: { entityId: string, clientX: number, clientY: number }]
  // Right-click, the Menu key, or the Actions button on a portrait.
  'menu': [payload: { entityId: string, clientX: number, clientY: number }]
  'retry': []
}>()

const DRAG_THRESHOLD_PX = 8

const drag = ref<{ member: PartyMember, pointerId: number, startX: number, startY: number, x: number, y: number, moved: boolean } | null>(null)
let suppressClick = false
const broken = ref<string[]>([])

function label(context: PartyContext) {
  return `${context.campaignName} · ${context.partyName ?? 'No Party'}`
}

function onDown(event: PointerEvent, member: PartyMember) {
  suppressClick = false
  if (!member.canPlace || event.button !== 0 || drag.value) return
  drag.value = { member, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  window.addEventListener('keydown', onKey)
}

function onMove(event: PointerEvent) {
  const current = drag.value
  if (!current || event.pointerId !== current.pointerId) return
  current.x = event.clientX
  current.y = event.clientY
  if (!current.moved && Math.hypot(current.x - current.startX, current.y - current.startY) > DRAG_THRESHOLD_PX) current.moved = true
}

function finish() {
  window.removeEventListener('keydown', onKey)
  drag.value = null
}

function onUp(event: PointerEvent) {
  const current = drag.value
  if (!current || event.pointerId !== current.pointerId) return
  finish()
  if (!current.moved) return
  suppressClick = true
  emit('drop', { entityId: current.member.entityId, clientX: event.clientX, clientY: event.clientY })
}

function onCancel() {
  if (drag.value?.moved) suppressClick = true
  finish()
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') onCancel()
}

function openMenu(entityId: string, clientX: number, clientY: number) {
  // A menu request ends any drag in progress without placing anything.
  onCancel()
  emit('menu', { entityId, clientX, clientY })
}

function onContextMenu(event: MouseEvent, entityId: string) {
  event.preventDefault()
  openMenu(entityId, event.clientX, event.clientY)
}

function onActionsKey(event: KeyboardEvent, entityId: string) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  openMenu(entityId, rect.left + rect.width / 2, rect.top + rect.height / 2)
}

function onActionsButton(event: MouseEvent, entityId: string) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  openMenu(entityId, rect.left, rect.bottom)
}

function onClick(event: MouseEvent, entityId: string) {
  // Keyboard activation (detail 0) always opens.
  if (suppressClick && event.detail > 0) {
    suppressClick = false
    return
  }
  emit('open', entityId)
}

// A vertical swipe scrolls the list only when there is something to scroll.
// Otherwise every touch gesture on a portrait is a drag -- including a steep
// one, which the browser would take as a scroll.
const list = ref<HTMLElement | null>(null)
const scrollable = ref(false)
let listObserver: ResizeObserver | null = null

function measure() {
  const element = list.value
  scrollable.value = Boolean(element) && element!.scrollHeight > element!.clientHeight + 1
}

onMounted(() => {
  listObserver = new ResizeObserver(measure)
  if (list.value) listObserver.observe(list.value as unknown as Element)
  measure()
})
onUpdated(measure)

onBeforeUnmount(() => {
  listObserver?.disconnect()
  finish()
})
</script>

<template>
  <nav
    class="flex w-16 flex-col items-center gap-2"
    aria-label="Party roster"
  >
    <p
      v-if="props.status === 'loading' && !props.contexts.length"
      class="w-16 shrink-0 rounded-full border border-eldra-accent/32 bg-eldra-panel/90 px-1 py-1 text-center text-[0.6rem] uppercase tracking-wider text-eldra-text-muted"
      role="status"
      data-rail-status="loading"
    >
      Party…
    </p>
    <div
      v-else-if="props.status === 'error'"
      class="flex w-16 shrink-0 flex-col items-center gap-1 border border-amber-300/40 bg-eldra-panel/95 px-1 py-1 text-center text-[0.6rem] leading-tight text-amber-100"
      role="status"
      data-rail-status="error"
    >
      <span>{{ props.members.length ? 'Party not refreshed' : 'Party unavailable' }}</span>
      <button
        type="button"
        class="min-h-7 w-full border border-eldra-accent/40 text-[0.6rem] uppercase tracking-wider text-eldra-text hover:text-eldra-text-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-eldra-accent-bright [@media(pointer:coarse)]:min-h-11"
        data-rail-retry
        @click="emit('retry')"
      >
        Retry
      </button>
    </div>
    <component
      :is="props.campaignsHref ? 'a' : 'p'"
      v-else-if="props.status === 'ready' && !props.contexts.length && props.isManager"
      :href="props.campaignsHref"
      class="w-16 shrink-0 border border-eldra-accent/32 bg-eldra-panel/90 px-1 py-1 text-center text-[0.6rem] leading-tight text-eldra-text-muted hover:text-eldra-text-strong"
      title="No active Party in this World. Create one under Campaigns."
      data-rail-status="empty"
    >
      No Party
    </component>
    <select
      v-if="props.contexts.length > 1"
      class="w-16 shrink-0 border bg-eldra-panel/95 px-1 py-1.5 text-[0.65rem] text-eldra-text [@media(pointer:coarse)]:min-h-11"
      :class="props.selectedKey ? 'border-eldra-accent/32' : 'border-eldra-accent-bright'"
      data-rail-context-select
      aria-label="Campaign and Party"
      :title="props.contexts.find(item => item.key === props.selectedKey) ? label(props.contexts.find(item => item.key === props.selectedKey)!) : 'Choose a Party'"
      :value="props.selectedKey"
      @change="emit('select-context', ($event.target as HTMLSelectElement).value)"
    >
      <option
        value=""
        disabled
      >
        Party…
      </option>
      <option
        v-for="context in props.contexts"
        :key="context.key"
        :value="context.key"
      >
        {{ label(context) }}
      </option>
    </select>

    <div
      ref="list"
      class="flex min-h-0 w-full flex-col items-center gap-2 overflow-y-auto py-1">
      <div
        v-for="member in props.members"
        :key="member.entityId"
        class="relative w-14 shrink-0"
      >
        <button
          type="button"
          class="relative flex w-full select-none flex-col items-center gap-0.5"
          :class="scrollable ? 'touch-pan-y' : 'touch-none'"
          :data-character-id="member.entityId"
          :aria-label="`${member.name}${props.placedIds.includes(member.entityId) ? ', on this map' : ''}`"
          :aria-pressed="props.activeId === member.entityId"
          :title="member.canPlace ? `${member.name} — drag onto the map to place` : member.name"
          @pointerdown="onDown($event, member)"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onCancel"
          @lostpointercapture="onCancel"
          @click="onClick($event, member.entityId)"
          @contextmenu="onContextMenu($event, member.entityId)"
          @keydown="onActionsKey($event, member.entityId)"
        >
          <span
            class="flex size-12 items-center justify-center overflow-hidden rounded-full border-2 bg-eldra-panel/95 text-base font-bold text-eldra-text-strong shadow-[0_6px_14px_rgba(0,0,0,0.45)]"
            :class="props.activeId === member.entityId ? 'border-eldra-accent-bright' : 'border-eldra-accent/55'"
          >
            <img
              v-if="member.imageUrl && !broken.includes(member.imageUrl)"
              :src="member.imageUrl"
              alt=""
              draggable="false"
              class="pointer-events-none size-full object-cover"
              @error="broken.push(member.imageUrl)"
            >
            <span v-else>{{ member.name.charAt(0).toUpperCase() }}</span>
          </span>
          <span
            v-if="props.placedIds.includes(member.entityId)"
            class="eldra-rail-placed absolute right-0 top-0 flex size-5 items-center justify-center rounded-full border border-eldra-accent/55 bg-eldra-accent text-eldra-ink"
          >
            <UIcon
              name="i-lucide-map-pin"
              class="size-3"
            />
          </span>
          <span class="w-full truncate bg-eldra-panel/90 px-1 text-center text-[0.65rem] text-eldra-text">{{ member.name }}</span>
        </button>
        <button
          type="button"
          class="absolute left-0 top-0 flex size-5 items-center justify-center rounded-full border border-eldra-accent/55 bg-eldra-panel text-eldra-text-soft hover:text-eldra-text-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-eldra-accent-bright [@media(pointer:coarse)]:size-7"
          :aria-label="`Actions for ${member.name}`"
          aria-haspopup="menu"
          :data-actions-for="member.entityId"
          @click="onActionsButton($event, member.entityId)"
          @keydown="onActionsKey($event, member.entityId)"
        >
          <UIcon
            name="i-lucide-ellipsis"
            class="size-3"
          />
        </button>
      </div>
    </div>

    <div
      v-if="drag?.moved"
      class="pointer-events-none fixed z-[200] flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center overflow-hidden rounded-full border-2 border-eldra-accent-bright bg-eldra-panel text-base font-bold text-eldra-text-strong opacity-80"
      :style="{ left: `${drag.x}px`, top: `${drag.y}px` }"
    >
      <img
        v-if="drag.member.imageUrl"
        :src="drag.member.imageUrl"
        alt=""
        class="size-full object-cover"
      >
      <span v-else>{{ drag.member.name.charAt(0).toUpperCase() }}</span>
    </div>
  </nav>
</template>
