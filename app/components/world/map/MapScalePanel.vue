<script setup lang="ts">
// Review / calibrate / recalibrate / clear a map's saved scale. Presentational:
// the picks and the save live in useMapMeasure. Offered to map editors in Build;
// Players use the saved scale (the ruler) but never see this panel, and the
// scale endpoint refuses anyone without the map-edit capability regardless.
import type { CalibrationPhase } from '~/lib/eldra/map-measure'
import {
  describeScale, formatNumber, MAP_SCALE_UNITS, MAP_SCALE_UNIT_LABELS, SCALE_MODEL_NOTE, SCALE_NOT_SET_LABEL,
  type MapScaleUnit, type ScaleStatus
} from '~/lib/eldra/map-scale'

const props = defineProps<{
  status: ScaleStatus
  phase: CalibrationPhase
  pickNotice: string
  separation: number
  saving: boolean
  error: string
  info: string
}>()

const distanceText = defineModel<string>('distanceText', { required: true })
const unit = defineModel<MapScaleUnit>('unit', { required: true })

const emit = defineEmits<{ start: [], cancel: [], repick: [], save: [], clear: [], close: [] }>()

const confirmingClear = ref(false)
watch(() => props.status, () => { confirmingClear.value = false })

const picking = computed(() => props.phase === 'picking-a' || props.phase === 'picking-b')
const hasScale = computed(() => props.status.state !== 'none')
</script>

<template>
  <section
    class="eldra-ornate-panel eldra-glass-surface absolute top-32 z-30 w-80 max-w-[calc(100vw-2rem)] border px-4 py-3 text-sm text-eldra-text left-[calc(var(--eldra-map-inset-left,0px)+1rem)]"
    data-map-scale-panel
    aria-label="Map scale"
  >
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-[0.25em] text-eldra-accent-text">Map scale</h2>
      <button type="button" class="text-xs uppercase tracking-wider text-eldra-text-faint hover:text-eldra-text" data-scale-close @click="emit('close')">Close</button>
    </div>

    <div v-if="phase === 'idle'" class="mt-2 space-y-2">
      <p v-if="status.state === 'none'" data-scale-status>{{ SCALE_NOT_SET_LABEL }}</p>
      <template v-else>
        <p data-scale-status>{{ describeScale(status.scale) }}</p>
        <p v-if="status.state === 'stale'" class="text-xs text-red-200" role="alert">{{ status.reason }}</p>
      </template>
      <p class="text-xs text-eldra-text-faint">{{ SCALE_MODEL_NOTE }}</p>
      <p v-if="info" class="text-xs text-eldra-accent-text" role="status">{{ info }}</p>
      <p v-if="error" class="text-xs text-red-200" role="alert">{{ error }}</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" data-scale-start @click="emit('start')">
          {{ hasScale ? 'Recalibrate' : 'Set scale' }}
        </button>
        <template v-if="hasScale">
          <button v-if="!confirmingClear" type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] disabled:opacity-40" :disabled="saving" data-scale-clear @click="confirmingClear = true">
            Clear scale
          </button>
          <button v-else type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] disabled:opacity-40" :disabled="saving" data-scale-clear-confirm @click="emit('clear')">
            Confirm clear
          </button>
        </template>
      </div>
    </div>

    <div v-else-if="picking" class="mt-2 space-y-2">
      <p data-scale-instruction>
        {{ phase === 'picking-a' ? 'Click the first point of a distance you know.' : 'Now click the second point.' }}
      </p>
      <p v-if="pickNotice" class="text-xs text-red-200" role="alert">{{ pickNotice }}</p>
      <p class="text-xs text-eldra-text-faint">Pick two points far apart for accuracy. Drag to pan, scroll or pinch to zoom, Esc cancels.</p>
      <div class="flex gap-2">
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" data-scale-cancel @click="emit('cancel')">Cancel</button>
      </div>
    </div>

    <form v-else class="mt-2 space-y-2" @submit.prevent="emit('save')">
      <p class="text-xs text-eldra-text-faint">
        The two points are {{ formatNumber(separation) }} map units apart. Enter the real distance between them.
      </p>
      <div class="flex gap-2">
        <label class="flex-1 text-xs">
          <span class="sr-only">Real distance</span>
          <input
            v-model="distanceText"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            placeholder="Distance"
            class="w-full border border-eldra-accent/38 bg-eldra-panel px-2 py-1.5 text-sm text-eldra-text"
            data-scale-distance
            :disabled="saving"
          >
        </label>
        <label class="text-xs">
          <span class="sr-only">Unit</span>
          <select v-model="unit" class="border border-eldra-accent/38 bg-eldra-panel px-2 py-1.5 text-sm text-eldra-text" data-scale-unit :disabled="saving">
            <option v-for="option in MAP_SCALE_UNITS" :key="option" :value="option">{{ MAP_SCALE_UNIT_LABELS[option] }}</option>
          </select>
        </label>
      </div>
      <p class="text-xs text-eldra-text-faint">{{ SCALE_MODEL_NOTE }}</p>
      <p v-if="error" class="text-xs text-red-200" role="alert" data-scale-error>{{ error }}</p>
      <div class="flex flex-wrap gap-2">
        <button type="submit" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] disabled:opacity-40" :disabled="saving" data-scale-save>
          {{ saving ? 'Saving…' : 'Save scale' }}
        </button>
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" :disabled="saving" data-scale-repick @click="emit('repick')">Pick again</button>
        <button type="button" class="eldra-map-control eldra-map-control-touch rounded-none px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.2em]" :disabled="saving" data-scale-cancel @click="emit('cancel')">Cancel</button>
      </div>
    </form>
  </section>
</template>
