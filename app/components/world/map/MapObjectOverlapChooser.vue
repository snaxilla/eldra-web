<script setup lang="ts">
// Universal Move tool, section 4 (overlapping objects). Appears only when
// WorldMapLeaflet.client.vue's startMoveGesture resolves a pointerdown to
// multiple equally-valid movable candidates with none of them already
// selected (resolveHitDecision's 'ambiguous' case) -- a deliberately
// compact chooser, not a Layers-panel redesign. Positioned at the raw
// viewport point the pointerdown landed on (clientX/clientY), since that's
// the only coordinate space available before any one candidate is chosen.
export type OverlapCandidate = {
  kind: 'pin' | 'label' | 'road' | 'overlay' | 'token' | 'area-template'
  objectId: string
  label: string
  distancePx: number
  // Real rendered stack rank (the chooser lists topmost first).
  stackRank?: number
}

const props = defineProps<{
  candidates: OverlapCandidate[]
  clientX: number
  clientY: number
}>()

const emit = defineEmits<{
  (e: 'choose', candidate: OverlapCandidate): void
  (e: 'close'): void
}>()

const kindLabel: Record<OverlapCandidate['kind'], string> = {
  pin: 'Pin',
  label: 'Label',
  road: 'Road',
  overlay: 'Overlay',
  token: 'Token',
  'area-template': 'Quick overlay',
}

// Keeps the popover on-screen near the click point without needing a
// measured-after-render reflow -- a fixed small offset/cap is enough for
// a handful of text rows.
const style = computed(() => ({
  left: `${Math.min(props.clientX, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 240)}px`,
  top: `${Math.min(props.clientY, (typeof window !== 'undefined' ? window.innerHeight : 800) - 200)}px`,
}))

// Mobile pass: the chooser takes focus when it opens, so Escape (handled on the
// backdrop) works without a click first and keyboard users land on a choice.
const menu = ref<HTMLElement | null>(null)
onMounted(() => {
  menu.value?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
})
</script>

<template>
  <div class="fixed inset-0 z-50" @click.self="emit('close')" @keydown.escape="emit('close')">
    <div
      ref="menu"
      class="eldra-ornate-panel eldra-glass-surface absolute w-56 rounded-none border p-2"
      :style="style"
      role="menu"
      aria-label="Choose overlapping object"
    >
      <div class="px-2 py-1 text-[10px] uppercase tracking-[0.2em] text-eldra-text-faint">
        Select Object
      </div>
      <button
        v-for="candidate in candidates"
        :key="`${candidate.kind}-${candidate.objectId}`"
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-2 rounded-none px-2 py-1.5 text-left text-xs text-eldra-text-soft transition hover:bg-eldra-accent/14 hover:text-eldra-text-strong focus-visible:bg-eldra-accent/14 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright pointer-coarse:min-h-11"
        @click="emit('choose', candidate)"
      >
        <span class="truncate">{{ candidate.label }}</span>
        <span class="shrink-0 text-[10px] uppercase tracking-[0.15em] text-eldra-text-faint">{{ kindLabel[candidate.kind] }}</span>
      </button>
      <button
        type="button"
        class="mt-1 w-full rounded-none border-t border-eldra-accent/18 px-2 py-1.5 text-left text-[11px] text-eldra-text-faint transition hover:text-eldra-text-strong focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-eldra-accent-bright pointer-coarse:min-h-11"
        @click="emit('close')"
      >
        Cancel
      </button>
    </div>
  </div>
</template>
