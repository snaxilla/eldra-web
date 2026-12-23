<script setup lang="ts">
// The one context menu on the World Map: empty spot, map object and Party
// portrait all render through here. Presentational -- the page decides which
// actions exist (see lib/eldra/map-context-menu.ts) and runs them.
//
// A menu has up to three steps in the same panel: the action list, a picker
// (Locate Player…, Place Character…) and a confirmation for destructive
// actions, which names what will be affected.
import { clampMenuPosition, type MapMenuAction } from '~/lib/eldra/map-context-menu'

export type MapMenuPicker = {
  title: string
  emptyText: string
  items: Array<{ id: string, label: string, hint?: string }>
}

const props = defineProps<{
  title: string
  x: number
  y: number
  actions: MapMenuAction[]
  pickers?: Record<string, MapMenuPicker>
  // Why this menu cannot act right now (stale target); replaces the list.
  unavailable?: string
}>()

const emit = defineEmits<{
  'action': [id: MapMenuAction['id']]
  'pick': [payload: { actionId: MapMenuAction['id'], itemId: string }]
  'close': []
}>()

const root = ref<HTMLElement | null>(null)
const position = ref<{ left: number, top: number } | null>(null)
const stage = ref<{ kind: 'actions' } | { kind: 'picker', action: MapMenuAction } | { kind: 'confirm', action: MapMenuAction }>({ kind: 'actions' })

// Focus returns to whatever had it, if it is still on the page.
const opener = import.meta.client ? (document.activeElement as HTMLElement | null) : null

const picker = computed(() => (stage.value.kind === 'picker' ? props.pickers?.[stage.value.action.id] : undefined))
const heading = computed(() => {
  if (stage.value.kind === 'picker') return picker.value?.title || props.title
  if (stage.value.kind === 'confirm') return 'Are you sure?'
  return props.title
})

function items(): HTMLElement[] {
  return Array.from(root.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]), [data-menu-confirm]') ?? [])
}

function focusFirst() {
  items()[0]?.focus()
}

async function place() {
  await nextTick()
  const element = root.value
  if (!element) return
  position.value = clampMenuPosition({
    x: props.x,
    y: props.y,
    width: element.offsetWidth,
    height: element.offsetHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight
  })
}

onMounted(async () => {
  await place()
  focusFirst()
})

onBeforeUnmount(() => {
  if (opener && document.contains(opener)) opener.focus({ preventScroll: true })
})

watch(stage, async () => {
  await place()
  focusFirst()
})

// A new target or list while open (the page re-derives it) keeps the menu on screen.
watch(() => [props.x, props.y, props.actions.length], place)

function choose(action: MapMenuAction) {
  if (action.disabledReason) return
  if (action.picker) stage.value = { kind: 'picker', action }
  else if (action.destructive) stage.value = { kind: 'confirm', action }
  else emit('action', action.id)
}

function pick(itemId: string) {
  if (stage.value.kind !== 'picker') return
  emit('pick', { actionId: stage.value.action.id, itemId })
}

function back() {
  stage.value = { kind: 'actions' }
}

function onKeydown(event: KeyboardEvent) {
  const list = items()
  const index = list.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    list[(index + 1) % list.length]?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    list[(index - 1 + list.length) % list.length]?.focus()
  } else if (event.key === 'Home') {
    event.preventDefault()
    list[0]?.focus()
  } else if (event.key === 'End') {
    event.preventDefault()
    list[list.length - 1]?.focus()
  } else if ((event.key === 'ArrowLeft' || event.key === 'Backspace') && stage.value.kind !== 'actions') {
    event.preventDefault()
    back()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    emit('close')
  }
}

const itemClass = 'flex min-h-8 w-full items-center justify-between gap-2 rounded-none px-2 py-1.5 [@media(pointer:coarse)]:min-h-11 text-left text-xs text-eldra-text-soft transition hover:bg-eldra-accent/14 hover:text-eldra-text-strong focus-visible:bg-eldra-accent/14 focus-visible:text-eldra-text-strong focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright aria-disabled:cursor-not-allowed aria-disabled:opacity-50'
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-[60]"
      data-map-context-menu-backdrop
      @pointerdown.self="emit('close')"
      @contextmenu.prevent.self="emit('close')"
    >
      <div
        ref="root"
        class="eldra-ornate-panel eldra-glass-surface absolute w-60 max-w-[calc(100vw-1rem)] rounded-none border p-2"
        :style="position ? { left: `${position.left}px`, top: `${position.top}px` } : { left: `${x}px`, top: `${y}px`, visibility: 'hidden' }"
        role="menu"
        :aria-label="heading"
        data-map-context-menu
        @keydown="onKeydown"
        @contextmenu.prevent
      >
        <div class="truncate px-2 py-1 text-[10px] uppercase tracking-[0.2em] text-eldra-text-faint">
          {{ heading }}
        </div>

        <p
          v-if="unavailable"
          class="px-2 py-1.5 text-xs text-eldra-text-soft"
          role="status"
        >
          {{ unavailable }}
        </p>

        <template v-else-if="stage.kind === 'actions'">
          <button
            v-for="action in actions"
            :key="action.id"
            type="button"
            role="menuitem"
            :class="[itemClass, action.destructive ? 'text-red-200 hover:text-red-100' : '']"
            :aria-disabled="action.disabledReason ? 'true' : undefined"
            :aria-haspopup="action.picker ? 'menu' : undefined"
            :title="action.disabledReason"
            @click="choose(action)"
          >
            <span class="min-w-0 flex-1 truncate">{{ action.label }}</span>
            <span
              v-if="action.disabledReason"
              class="shrink-0 text-[10px] text-eldra-text-faint"
            >{{ action.disabledReason }}</span>
            <span
              v-else-if="action.picker"
              class="shrink-0 text-eldra-text-faint"
              aria-hidden="true"
            >›</span>
          </button>
        </template>

        <template v-else-if="stage.kind === 'picker'">
          <p
            v-if="!picker?.items.length"
            class="px-2 py-1.5 text-xs text-eldra-text-faint"
            role="status"
          >
            {{ picker?.emptyText || 'Nothing to choose.' }}
          </p>
          <button
            v-for="item in picker?.items ?? []"
            :key="item.id"
            type="button"
            role="menuitem"
            :class="itemClass"
            @click="pick(item.id)"
          >
            <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
            <span
              v-if="item.hint"
              class="shrink-0 text-[10px] text-eldra-text-faint"
            >{{ item.hint }}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            :class="[itemClass, 'mt-1 border-t border-eldra-accent/18 text-eldra-text-faint']"
            @click="back"
          >
            Back
          </button>
        </template>

        <template v-else>
          <p class="px-2 py-1.5 text-xs text-eldra-text">
            {{ stage.action.label.replace(/…$/, '') }}?
            <span
              v-if="stage.action.confirmMessage"
              class="block pt-1 text-eldra-text-faint"
            >{{ stage.action.confirmMessage }}</span>
          </p>
          <button
            type="button"
            role="menuitem"
            data-menu-confirm
            :class="[itemClass, 'text-red-200 hover:text-red-100']"
            @click="emit('action', stage.action.id)"
          >
            {{ stage.action.label.startsWith('Remove') ? 'Remove token' : 'Confirm' }}
          </button>
          <button
            type="button"
            role="menuitem"
            :class="[itemClass, 'text-eldra-text-faint']"
            @click="back"
          >
            Cancel
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>
