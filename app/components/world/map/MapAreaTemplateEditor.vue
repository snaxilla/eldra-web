<script setup lang="ts">
// Quick Overlay editor -- a compact panel for placing a new circle/rectangle
// (Place / Cancel) or editing an existing one (Save / Cancel). It owns only the
// fields; the page decides what saving means. Sizes are typed in the chosen unit
// and sent as real-world metres (the stored form); the footprint on the map is
// derived from the map's scale, so it always agrees with Measure.
import {
  MAP_SCALE_UNIT_LABELS, MAP_SCALE_UNITS, METERS_PER_UNIT, fromMeters, parseDistanceInput,
  type MapExtent, type MapScale, type MapScaleUnit
} from '~/lib/eldra/map-scale'
import {
  DEFAULT_AREA_COLOR, MAX_AREA_FILL_OPACITY, MAX_AREA_LABEL_LENGTH, DEFAULT_AREA_FILL_OPACITY,
  defaultAreaSizeMeters, describeAreaSize, validateAreaGeometry,
  type AreaTemplateShape, type AreaTemplateVisibility
} from '~/lib/eldra/area-template'

export type AreaEditorValue = {
  shape: AreaTemplateShape
  x: number
  y: number
  radiusMeters?: number
  widthMeters?: number
  heightMeters?: number
  labelText: string
  displayUnit: MapScaleUnit
  color: string
  fillOpacity: number
  visibility: AreaTemplateVisibility
}

const props = defineProps<{
  mode: 'create' | 'edit'
  shape: AreaTemplateShape
  point: { x: number, y: number }
  scale: MapScale
  extent: MapExtent | null
  // Present when editing: the saved values to start from.
  initial?: Partial<AreaEditorValue> | null
  saving?: boolean
  error?: string
}>()

const emit = defineEmits<{
  save: [value: AreaEditorValue]
  cancel: []
  draft: [value: AreaEditorValue | null]
}>()

const defaults = defaultAreaSizeMeters(props.scale, props.extent)
const unit = ref<MapScaleUnit>(props.initial?.displayUnit ?? props.scale.displayUnit)
const toText = (meters: number | undefined, u: MapScaleUnit) => (meters === undefined ? '' : String(Number(fromMeters(meters, u).toPrecision(6))))
const labelText = ref(props.initial?.labelText ?? '')
const sizeA = ref(toText(props.shape === 'circle' ? (props.initial?.radiusMeters ?? defaults.radiusMeters) : (props.initial?.widthMeters ?? defaults.widthMeters), unit.value))
const sizeB = ref(toText(props.initial?.heightMeters ?? defaults.heightMeters, unit.value))
const color = ref(props.initial?.color ?? DEFAULT_AREA_COLOR)
const fillOpacity = ref(props.initial?.fillOpacity ?? DEFAULT_AREA_FILL_OPACITY)
const hidden = ref((props.initial?.visibility ?? 'world') === 'private')

// Changing the unit keeps the same real size: the numbers are re-expressed.
function changeUnit(next: MapScaleUnit) {
  const meters = (text: string) => {
    const n = parseDistanceInput(text)
    return n === null ? null : n * METERS_PER_UNIT[unit.value]
  }
  const a = meters(sizeA.value)
  const b = meters(sizeB.value)
  unit.value = next
  if (a !== null) sizeA.value = toText(a, next)
  if (b !== null) sizeB.value = toText(b, next)
}

const value = computed<AreaEditorValue | null>(() => {
  const a = parseDistanceInput(sizeA.value)
  const b = parseDistanceInput(sizeB.value)
  const per = METERS_PER_UNIT[unit.value]
  if (a === null || (props.shape === 'rectangle' && b === null)) return null
  return {
    shape: props.shape,
    x: props.point.x,
    y: props.point.y,
    ...(props.shape === 'circle' ? { radiusMeters: a * per } : { widthMeters: a * per, heightMeters: (b as number) * per }),
    labelText: labelText.value.trim(),
    displayUnit: unit.value,
    color: color.value,
    fillOpacity: fillOpacity.value,
    visibility: hidden.value ? 'private' : 'world'
  }
})

const problem = computed(() => {
  if (!value.value) return props.shape === 'circle' ? 'Enter a radius, like 20.' : 'Enter a width and a height, like 30.'
  const result = validateAreaGeometry(value.value, props.scale, props.extent)
  return result.ok ? '' : result.message
})

const sizeSummary = computed(() => (value.value && !problem.value ? describeAreaSize(props.shape, value.value, unit.value) : ''))

// The map shows what the editor holds, live; closing the editor clears it.
watch([value, problem], () => emit('draft', value.value && !problem.value ? value.value : null), { immediate: true })
onBeforeUnmount(() => emit('draft', null))

function submit() {
  if (value.value && !problem.value && !props.saving) emit('save', value.value)
}

const title = computed(() => `${props.mode === 'create' ? 'Add' : 'Edit'} ${props.shape === 'circle' ? 'circle' : 'rectangle'} overlay`)
const fieldClass = 'w-full rounded border border-white/15 bg-black/30 px-2 py-1 text-sm text-white'
</script>

<template>
  <form
    data-map-area-editor
    class="absolute top-32 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] z-[1150] w-72 rounded-lg border border-eldra-accent/30 bg-eldra-panel/95 p-3 text-sm text-white shadow-xl backdrop-blur max-md:bottom-24 max-md:top-auto max-md:w-[calc(100vw-2rem)]"
    :aria-label="title"
    @submit.prevent="submit"
    @keydown.esc.stop.prevent="emit('cancel')"
  >
    <div class="mb-2 flex items-center justify-between">
      <span class="font-semibold">{{ title }}</span>
      <button type="button" class="rounded px-1 text-white/60 hover:text-white" aria-label="Cancel" @click="emit('cancel')">✕</button>
    </div>

    <label class="mb-2 block">
      <span class="mb-0.5 block text-xs text-white/60">Label (optional)</span>
      <input v-model="labelText" data-area-label :maxlength="MAX_AREA_LABEL_LENGTH" :class="fieldClass" placeholder="e.g. Fireball">
    </label>

    <div class="mb-2 grid grid-cols-2 gap-2">
      <label class="block">
        <span class="mb-0.5 block text-xs text-white/60">{{ shape === 'circle' ? 'Radius (centre to edge)' : 'Width' }}</span>
        <input v-model="sizeA" data-area-size-a inputmode="decimal" :class="fieldClass">
      </label>
      <label v-if="shape === 'rectangle'" class="block">
        <span class="mb-0.5 block text-xs text-white/60">Height</span>
        <input v-model="sizeB" data-area-size-b inputmode="decimal" :class="fieldClass">
      </label>
      <label class="block" :class="shape === 'circle' ? '' : 'col-span-2'">
        <span class="mb-0.5 block text-xs text-white/60">Unit</span>
        <select :value="unit" data-area-unit :class="fieldClass" @change="changeUnit(($event.target as HTMLSelectElement).value as MapScaleUnit)">
          <option v-for="u in MAP_SCALE_UNITS" :key="u" :value="u">{{ MAP_SCALE_UNIT_LABELS[u] }}</option>
        </select>
      </label>
    </div>

    <p v-if="sizeSummary" data-area-summary class="mb-2 text-xs text-white/70">{{ sizeSummary }}</p>
    <p v-if="problem" data-area-problem class="mb-2 text-xs text-amber-300" role="alert">{{ problem }}</p>

    <div class="mb-2 grid grid-cols-2 gap-2">
      <label class="block">
        <span class="mb-0.5 block text-xs text-white/60">Colour</span>
        <input v-model="color" data-area-color type="color" class="h-8 w-full rounded border border-white/15 bg-black/30">
      </label>
      <label class="block">
        <span class="mb-0.5 block text-xs text-white/60">Fill {{ Math.round(fillOpacity * 100) }}%</span>
        <input v-model.number="fillOpacity" data-area-opacity type="range" min="0" :max="MAX_AREA_FILL_OPACITY" step="0.05" class="w-full">
      </label>
    </div>

    <label class="mb-3 flex items-center gap-2 text-xs text-white/80">
      <input v-model="hidden" data-area-hidden type="checkbox">
      Hide from other players
    </label>

    <p v-if="error" data-area-error class="mb-2 text-xs text-red-300" role="alert">{{ error }}</p>

    <div class="flex justify-end gap-2">
      <button type="button" data-area-cancel class="rounded border border-white/20 px-3 py-1 hover:bg-white/10" @click="emit('cancel')">Cancel</button>
      <button type="submit" data-area-save class="rounded bg-eldra-accent/80 px-3 py-1 font-semibold text-black disabled:opacity-40" :disabled="Boolean(problem) || saving">
        {{ mode === 'create' ? 'Place' : 'Save' }}
      </button>
    </div>
  </form>
</template>
