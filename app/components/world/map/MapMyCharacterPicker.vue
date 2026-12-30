<script setup lang="ts">
// "My Character": the viewer's own characters in this World, as a small
// portrait/name picker anchored under the ribbon. Presentational -- the page
// loads the list (owned + readable, from the World's existing character list)
// and opens the chosen sheet in the floating-window system.
import { clampMenuPosition } from '~/lib/eldra/map-context-menu'

export type MyCharacterOption = { id: string, name: string, imageUrl: string | null }

const props = defineProps<{
  x: number
  y: number
  status: 'loading' | 'ready' | 'error'
  characters: MyCharacterOption[]
  passThrough?: string
  /** Where "Create a Character" goes from the empty state; omitted, no link. */
  createTo?: string
}>()

const emit = defineEmits<{
  choose: [character: MyCharacterOption]
  retry: []
  close: []
}>()

const root = ref<HTMLElement | null>(null)
const position = ref<{ left: number, top: number } | null>(null)
const broken = ref<string[]>([])
const opener = import.meta.client ? (document.activeElement as HTMLElement | null) : null

// Presses over `passThrough` (the map tool ribbon) are not click-aways: the
// press does nothing and the click is handed to the control underneath, which
// then switches tools or closes this menu itself -- one press, one activation,
// and nothing reaches the map.
function passThroughTarget(event: MouseEvent): HTMLElement | null {
  if (!props.passThrough) return null
  const backdrop = event.currentTarget as HTMLElement
  for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
    if (backdrop.contains(element)) continue
    if (!(element as HTMLElement).closest?.(props.passThrough)) return null
    return (element as HTMLElement).closest<HTMLElement>('button, [role="menuitem"], a')
  }
  return null
}

function onBackdropPointerdown(event: PointerEvent) {
  if (passThroughTarget(event)) {
    event.preventDefault()
    return
  }
  emit('close')
}

function onBackdropClick(event: MouseEvent) {
  passThroughTarget(event)?.click()
}

function items(): HTMLElement[] {
  return Array.from(root.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
}

async function place() {
  await nextTick()
  const element = root.value
  if (!element) return
  position.value = clampMenuPosition({ x: props.x, y: props.y, width: element.offsetWidth, height: element.offsetHeight, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight })
}

// Loading and empty states have nothing to choose: the picker itself takes focus
// so Escape still closes it.
function focusFirst() {
  const first = items()[0]
  if (first) first.focus()
  else root.value?.focus({ preventScroll: true })
}

onMounted(async () => {
  await place()
  focusFirst()
})
watch(() => [props.status, props.characters.length], async () => {
  await place()
  if (!items().includes(document.activeElement as HTMLElement)) focusFirst()
})
onBeforeUnmount(() => {
  if (opener && document.contains(opener)) opener.focus({ preventScroll: true })
})

function onKeydown(event: KeyboardEvent) {
  const list = items()
  const index = list.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'Escape') {
    // Only this picker closes: no draft, window or other tool is touched.
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    list[(index + 1) % list.length]?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    list[(index - 1 + list.length) % list.length]?.focus()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    emit('close')
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-[60]"
      data-my-character-backdrop
      @pointerdown.self="onBackdropPointerdown"
      @click.self="onBackdropClick"
      @contextmenu.prevent.self="emit('close')"
    >
      <div
        ref="root"
        class="eldra-ornate-panel eldra-glass-surface absolute flex max-h-[min(24rem,calc(100vh-2rem))] w-64 max-w-[calc(100vw-1rem)] flex-col rounded-none border p-2 focus:outline-none"
        :style="position ? { left: `${position.left}px`, top: `${position.top}px` } : { left: `${x}px`, top: `${y}px`, visibility: 'hidden' }"
        role="menu"
        aria-label="My Character"
        tabindex="-1"
        data-my-character-picker
        @keydown="onKeydown"
      >
        <div class="px-2 py-1 text-[10px] uppercase tracking-[0.2em] text-eldra-text-faint">
          My Character
        </div>
        <p
          v-if="status === 'loading'"
          class="px-2 py-2 text-xs text-eldra-text-muted"
          role="status"
        >
          Loading your characters…
        </p>
        <div
          v-else-if="status === 'error'"
          class="flex flex-col gap-2 px-2 py-2 text-xs text-eldra-text-soft"
          role="status"
        >
          <span>Your characters could not be loaded.</span>
          <button
            type="button"
            role="menuitem"
            class="eldra-button min-h-9 rounded-none px-3 text-xs [@media(pointer:coarse)]:min-h-11"
            @click="emit('retry')"
          >
            Retry
          </button>
        </div>
        <div
          v-else-if="!characters.length"
          class="flex flex-col gap-2 px-2 py-2 text-xs leading-relaxed text-eldra-text-soft"
          data-my-character-empty
        >
          <p role="status">
            You don't have a character in this World yet. Create one, or ask your GM to assign one to you.
          </p>
          <NuxtLink
            v-if="createTo"
            :to="createTo"
            role="menuitem"
            class="eldra-button inline-flex min-h-9 items-center justify-center rounded-none px-3 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-eldra-accent-bright [@media(pointer:coarse)]:min-h-11"
            data-my-character-create
            @click="emit('close')"
          >
            Create a Character
          </NuxtLink>
        </div>
        <div
          v-else
          class="min-h-0 overflow-y-auto"
        >
          <button
            v-for="character in characters"
            :key="character.id"
            type="button"
            role="menuitem"
            class="flex min-h-11 w-full items-center gap-2 rounded-none px-2 py-1 text-left text-sm text-eldra-text-soft hover:bg-eldra-accent/14 hover:text-eldra-text-strong focus-visible:bg-eldra-accent/14 focus-visible:text-eldra-text-strong focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright"
            :data-my-character="character.id"
            @click="emit('choose', character)"
          >
            <span class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-eldra-accent/55 bg-eldra-panel text-sm font-semibold text-eldra-accent">
              <img
                v-if="character.imageUrl && !broken.includes(character.imageUrl)"
                :src="character.imageUrl"
                alt=""
                class="size-full object-cover"
                @error="broken.push(character.imageUrl)"
              >
              <span
                v-else
                aria-hidden="true"
              >{{ character.name.charAt(0).toUpperCase() }}</span>
            </span>
            <span class="min-w-0 flex-1 truncate">{{ character.name }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
