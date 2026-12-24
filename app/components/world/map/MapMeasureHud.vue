<script setup lang="ts">
// The personal ruler's HUD: what to do next, the running distances, and visible
// Done / Undo / Cancel / Clear controls (touch needs no double-click or
// right-click). Presentational -- the state machine lives in
// app/lib/eldra/map-measure.ts and app/composables/useMapMeasure.ts.
import type { MeasurePhase, MeasureReadout } from '~/lib/eldra/map-measure'
import { describeScale, SCALE_NOT_SET_LABEL, type ScaleStatus } from '~/lib/eldra/map-scale'

const props = defineProps<{
  phase: MeasurePhase
  readout: MeasureReadout
  pointCount: number
  canFinish: boolean
  status: ScaleStatus
}>()

const emit = defineEmits<{ done: [], undo: [], cancel: [], clear: [] }>()

const instruction = computed(() => {
  if (props.phase === 'picking') return 'Click the map to set the start.'
  if (props.phase === 'drafting') return 'Click to add waypoints; move to preview the next segment.'
  return 'Measurement finished.'
})

const scaleLine = computed(() => {
  if (props.status.state === 'ok') return describeScale(props.status.scale)
  if (props.status.state === 'stale') return `${props.status.reason} Showing map units.`
  return `${SCALE_NOT_SET_LABEL} — distances are in map units.`
})
</script>

<template>
  <div
    v-if="phase !== 'idle'"
    class="eldra-ornate-panel eldra-glass-surface absolute left-1/2 top-4 z-30 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 border px-4 py-3 text-sm text-eldra-text max-md:bottom-24 max-md:top-auto"
    data-map-measure-hud
    role="group"
    aria-label="Measure"
  >
    <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.25em] text-eldra-accent-text">
      <UIcon name="i-lucide-ruler" class="h-4 w-4" />
      Measure
    </div>
    <p class="mt-1.5">{{ instruction }}</p>
    <p v-if="phase !== 'finished'" class="mt-1 text-xs text-eldra-text-faint">
      Drag to pan, scroll or pinch to zoom. Enter finishes, Backspace removes the last point, Esc cancels.
    </p>

    <ol v-if="readout.segments.length" class="mt-2 max-h-24 space-y-0.5 overflow-y-auto text-xs text-eldra-text-soft" aria-label="Segment distances">
      <li v-for="(label, index) in readout.segments" :key="index" class="flex justify-between gap-3">
        <span>Segment {{ index + 1 }}</span>
        <span>{{ label }}</span>
      </li>
    </ol>
    <div v-if="readout.segments.length" class="mt-1.5 flex justify-between gap-3 text-sm font-semibold" aria-live="polite" data-measure-total>
      <span>Total</span>
      <span>{{ readout.total }}</span>
    </div>

    <p class="mt-2 text-xs text-eldra-text-faint">{{ scaleLine }}</p>

    <div class="mt-3 flex flex-wrap gap-2">
      <template v-if="phase !== 'finished'">
        <button
          type="button"
          class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] disabled:opacity-40"
          :disabled="!canFinish"
          data-measure-done
          @click="emit('done')"
        >
          Done
        </button>
        <button
          type="button"
          class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] disabled:opacity-40"
          :disabled="pointCount === 0"
          data-measure-undo
          @click="emit('undo')"
        >
          Undo point
        </button>
        <button
          type="button"
          class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]"
          data-measure-cancel
          @click="emit('cancel')"
        >
          Cancel
        </button>
      </template>
      <button
        v-else
        type="button"
        class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]"
        data-measure-clear
        @click="emit('clear')"
      >
        Clear
      </button>
    </div>
  </div>
</template>
