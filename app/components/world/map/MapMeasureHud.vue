<script setup lang="ts">
// The one Measure panel: the current scale, how to measure, a way to set or
// change the scale (editors only), and a visible Close. Presentational -- state
// lives in app/composables/useMapMeasure.ts.
import type { CalibrationPhase, MeasurePhase } from '~/lib/eldra/map-measure'
import { describeMapWidth, MAP_SCALE_UNITS, MAP_SCALE_UNIT_LABELS, type MapScaleUnit, type ScaleStatus } from '~/lib/eldra/map-scale'

const props = defineProps<{
  status: ScaleStatus
  canEdit: boolean
  rulerPhase: MeasurePhase
  calibrationPhase: CalibrationPhase
  distance: string
  pickNotice: string
  saving: boolean
  error: string
  info: string
}>()

const distanceText = defineModel<string>('distanceText', { required: true })
const unit = defineModel<MapScaleUnit>('unit', { required: true })

const emit = defineEmits<{ close: [], 'start-scale': [], 'cancel-scale': [], repick: [], save: [] }>()

const usable = computed(() => props.status.state === 'ok')
const picking = computed(() => props.calibrationPhase === 'picking-a' || props.calibrationPhase === 'picking-b')
const entering = computed(() => props.calibrationPhase === 'entering')

const rulerInstruction = computed(() => {
  if (props.rulerPhase === 'drafting') return 'Click the end point.'
  if (props.rulerPhase === 'finished') return 'Click anywhere to measure again.'
  return 'Click a starting point on the map.'
})
</script>

<template>
  <section
    class="eldra-ornate-panel eldra-glass-surface absolute top-32 z-30 w-80 max-w-[calc(100vw-2rem)] border px-4 py-3 text-sm text-eldra-text left-[calc(var(--eldra-map-inset-left,0px)+1rem)] max-md:bottom-24 max-md:top-auto"
    data-map-measure-panel
    role="group"
    aria-label="Measure"
  >
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.25em] text-eldra-accent-text">
        <UIcon name="i-lucide-ruler" class="h-4 w-4" />
        Measure
        <span class="border border-eldra-accent/38 px-1.5 py-0.5 text-[0.6rem] tracking-[0.2em]" data-measure-active>On</span>
      </div>
      <button
        type="button"
        class="eldra-map-control eldra-map-control-touch rounded-none px-2 py-1 text-xs font-semibold uppercase tracking-[0.2em]"
        aria-label="Close Measure"
        data-measure-close
        @click="emit('close')"
      >
        Close
      </button>
    </div>

    <!-- Setting the scale -->
    <div v-if="picking" class="mt-2 space-y-2">
      <p data-scale-instruction>
        {{ calibrationPhase === 'picking-a' ? 'Step 1 of 2: click a point on the map.' : 'Step 2 of 2: click a second point.' }}
      </p>
      <p class="text-xs text-eldra-text-faint">Choose two points whose real distance apart you know, such as both ends of a road.</p>
      <p v-if="pickNotice" class="text-xs text-red-200" role="alert">{{ pickNotice }}</p>
      <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" data-scale-cancel @click="emit('cancel-scale')">Cancel</button>
    </div>

    <form v-else-if="entering" class="mt-2 space-y-2" @submit.prevent="emit('save')">
      <label class="block text-xs font-semibold" for="measure-scale-distance">Distance between these points</label>
      <div class="flex gap-2">
        <input
          id="measure-scale-distance"
          v-model="distanceText"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          class="w-full flex-1 border border-eldra-accent/38 bg-eldra-panel px-2 py-1.5 text-sm text-eldra-text"
          data-scale-distance
          :disabled="saving"
        >
        <select v-model="unit" aria-label="Unit" class="border border-eldra-accent/38 bg-eldra-panel px-2 py-1.5 text-sm text-eldra-text" data-scale-unit :disabled="saving">
          <option v-for="option in MAP_SCALE_UNITS" :key="option" :value="option">{{ MAP_SCALE_UNIT_LABELS[option] }}</option>
        </select>
      </div>
      <p v-if="error" class="text-xs text-red-200" role="alert" data-scale-error>{{ error }}</p>
      <div class="flex flex-wrap gap-2">
        <button type="submit" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] disabled:opacity-40" :disabled="saving" data-scale-save>
          {{ saving ? 'Saving…' : 'Save' }}
        </button>
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" :disabled="saving" data-scale-repick @click="emit('repick')">Pick again</button>
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" :disabled="saving" data-scale-cancel @click="emit('cancel-scale')">Cancel</button>
      </div>
    </form>

    <!-- Measuring -->
    <div v-else-if="usable" class="mt-2 space-y-2">
      <p data-measure-instruction>{{ rulerInstruction }}</p>
      <p v-if="distance" class="text-lg font-semibold" aria-live="polite" data-measure-distance>{{ distance }}</p>
      <p v-if="info" class="text-xs text-eldra-accent-text" role="status">{{ info }}</p>
      <p v-if="status.state === 'ok'" class="text-xs text-eldra-text-faint" data-scale-status>
        Scale set: this map is about {{ describeMapWidth(status.scale) }} wide.
      </p>
      <button v-if="canEdit" type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" data-scale-start @click="emit('start-scale')">Change scale</button>
    </div>

    <!-- No usable scale -->
    <div v-else class="mt-2 space-y-2">
      <template v-if="canEdit">
        <p data-scale-status>Set a scale to measure distances.</p>
        <p v-if="status.state === 'stale'" class="text-xs text-red-200" role="alert">{{ status.reason }}</p>
        <p class="text-xs text-eldra-text-faint">Mark two points whose real distance apart you know, then tell us how far apart they are.</p>
        <p v-if="info" class="text-xs text-eldra-accent-text" role="status">{{ info }}</p>
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" data-scale-start @click="emit('start-scale')">Set scale</button>
      </template>
      <p v-else data-scale-status>The GM hasn't set this map's scale.</p>
    </div>
  </section>
</template>
