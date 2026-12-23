<script setup lang="ts">
// Canonical Build Tool HUD. Communicates the active tool and how to use it
// (primary interaction, finish, cancel, undo). Every future Build Tool
// (Regions, Lighting, Walls, Fog, Tokens, ...) should add an entry to
// `copyByTool` below rather than introducing a parallel HUD.
type BuildToolId = 'select' | 'move' | 'pin' | 'image-overlay' | 'road' | 'text'

type BuildToolHudCopy = {
  label: string
  description?: string
  primary?: string
  finish?: string
  cancel?: string
  undo?: string
}

const props = defineProps<{
  show: boolean
  activeTool?: BuildToolId | string | null
  // A placement tool is waiting for the viewer: offer a visible Cancel.
  cancellable?: boolean
  // Pixels covered by an open right-hand editor, so the HUD (and its Cancel) stays visible beside it.
  rightInset?: number
}>()

const emit = defineEmits<{ cancel: [] }>()

const copyByTool: Record<BuildToolId, BuildToolHudCopy> = {
  select: {
    label: 'Select Tool',
    description: 'Click an object to select it.',
  },
  move: {
    label: 'Move Tool',
    description: 'Drag a pin, label, or road to reposition it.',
    primary: 'Pointer-down on an object and drag.',
    cancel: 'Esc cancels an active drag.',
  },
  pin: {
    label: 'Pin Tool',
    description: 'Places a pin linked to an entity or location.',
    primary: 'Click the map to place a pin.',
    cancel: 'Esc or Cancel to stop.',
  },
  'image-overlay': {
    label: 'Image Overlay Tool',
    description: 'Places a single image overlay on this map.',
    primary: 'Choose an image, then adjust it.',
    cancel: 'Esc or Cancel to stop.',
  },
  road: {
    label: 'Road Tool',
    description: 'Draws a multi-point road.',
    primary: 'Click to place vertices.',
    finish: 'Double-click to finish.',
    cancel: 'Esc discards the draft; Esc again or Cancel leaves the tool.',
    undo: 'Backspace removes the previous vertex.',
  },
  text: {
    label: 'Text Tool',
    description: 'Places a text label on the map.',
    primary: 'Click the map to place a label.',
    cancel: 'Esc or Cancel to stop.',
  },
}

const copy = computed<BuildToolHudCopy>(() => {
  const tool = (props.activeTool || 'select') as BuildToolId
  return copyByTool[tool] || copyByTool.select
})
</script>

<template>
  <div
    v-if="show"
    role="status"
    aria-live="polite"
    :style="{ '--hud-right': `calc(${rightInset ?? 0}px + 1rem)` }"
    class="pointer-events-none absolute z-20 max-w-xs max-md:inset-x-4 max-md:bottom-24 max-md:max-w-none md:right-[var(--hud-right)] md:top-4 rounded-none border border-eldra-accent/38 bg-eldra-panel/86 px-4 py-3 text-sm text-eldra-accent-text backdrop-blur shadow-[0_0_24px_rgba(201,164,90,0.12)]"
  >
    <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.25em]">
      <UIcon
        name="i-lucide-pencil-ruler"
        class="h-4 w-4"
      />
      {{ copy.label }}
    </div>

    <div
      v-if="copy.description"
      class="mt-1.5 text-eldra-text-soft"
    >
      {{ copy.description }}
    </div>

    <div
      v-if="copy.primary || copy.finish || copy.cancel || copy.undo"
      class="mt-2 space-y-0.5 text-xs text-eldra-text-faint"
    >
      <div v-if="copy.primary">{{ copy.primary }}</div>
      <div v-if="copy.finish">{{ copy.finish }}</div>
      <div v-if="copy.cancel">{{ copy.cancel }}</div>
      <div v-if="copy.undo">{{ copy.undo }}</div>
    </div>

    <button
      v-if="cancellable"
      type="button"
      class="eldra-map-control eldra-map-control-touch pointer-events-auto mt-3 inline-flex items-center gap-2 rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]"
      data-map-tool-cancel
      @click="emit('cancel')"
    >
      <UIcon
        name="i-lucide-x"
        class="eldra-map-control-icon h-4 w-4"
      />
      Cancel
    </button>
  </div>
</template>
