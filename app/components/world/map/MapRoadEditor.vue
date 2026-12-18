<script setup lang="ts">
// Reference implementation for Scene Graph object editors. Structure to
// follow for future editors (Regions, Lighting, Walls, Fog, Tokens):
// - The parent page owns a small draft object (id + editable fields) and
//   passes it down; this component mutates it directly via v-model, the
//   same lifted-state pattern MapPinEditor.vue uses for `editingPin`.
// - Nothing here talks to persistence directly -- the parent's existing
//   canonical Scene Layer Object sync path (writeSceneLayerObjectsForMap)
//   handles that on `save`.
// - Read-only derived data (vertex count) is passed pre-computed rather
//   than handing this component raw LayerObject/geometry internals, so it
//   stays decoupled from the Scene Graph object shape.
// - Sections are already split (Name, Info, Actions) so a future property
//   (style, width, labels) can be added as its own section without
//   restructuring the component.

// Dash pattern is stored as a semantic intent ('solid'/'dashed'/'dotted'),
// not a raw Leaflet dashArray string -- the renderer decides how to turn
// that intent into engine-specific drawing instructions (see
// .github/docs/architecture/scene-graph.md's Style section).
type RoadDashPattern = 'solid' | 'dashed' | 'dotted'

// A preset is authoring convenience, not a constraint: picking one
// populates the four style fields below, but those fields (not the
// preset id) remain the actual source of truth for rendering -- the
// preset is only remembered so the editor can show "this Road started
// life as a Stone Road" even after individual values are overridden.
// 'custom' is the implicit value for any Road with no recognized preset,
// including every Road persisted before this feature existed.
type RoadPresetId = 'custom' | 'trail' | 'dirt-road' | 'stone-road' | 'kings-road'

type RoadDraft = {
  objectId: string
  name: string
  preset: RoadPresetId
  color: string
  width: number
  opacity: number
  dashPattern: RoadDashPattern
}

const DASH_PATTERN_OPTIONS: { label: string; value: RoadDashPattern }[] = [
  { label: 'Solid', value: 'solid' },
  { label: 'Dashed', value: 'dashed' },
  { label: 'Dotted', value: 'dotted' },
]

type RoadPresetDefinition = {
  id: RoadPresetId
  label: string
  color?: string
  width?: number
  opacity?: number
  dashPattern?: RoadDashPattern
}

const ROAD_PRESETS: RoadPresetDefinition[] = [
  { id: 'custom', label: 'Custom' },
  { id: 'trail', label: 'Trail', color: '#8b5a2b', width: 2, opacity: 0.7, dashPattern: 'dotted' },
  { id: 'dirt-road', label: 'Dirt Road', color: '#c2a173', width: 4, opacity: 0.85, dashPattern: 'dashed' },
  { id: 'stone-road', label: 'Stone Road', color: '#b8b8b8', width: 4, opacity: 0.9, dashPattern: 'solid' },
  { id: 'kings-road', label: "King's Road", color: '#e8dfc8', width: 6, opacity: 1, dashPattern: 'solid' },
]

const props = defineProps<{
  open: boolean
  editingRoad: RoadDraft | null
  vertexCount: number
  saving: boolean
  saveError?: string
  // GM Visibility Controls pass -- see MapImageOverlayEditor.vue's
  // identical props for the full rationale (effective value computed by
  // the parent; Owner/GM-only gate).
  canManageVisibility?: boolean
  visibility?: 'world' | 'private'
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'save'): void
  (e: 'delete'): void
  // Universal Move tool -- activates the shared Build-toolbar Move tool
  // (see index.vue's setActiveBuildTool), which whole-line-translates
  // every vertex together. Separate from vertex editing, which this
  // editor doesn't expose at all (see vertexCount's own header -- it's
  // read-only here by design).
  (e: 'start-move'): void
  (e: 'set-visibility', value: 'world' | 'private'): void
}>()

// Applies a preset's defaults to the draft's style fields. Does not
// touch `preset` itself -- the <select>'s v-model already set that.
// Only fires on an explicit preset change, so it never runs again just
// because the user tweaked a slider afterward -- the preset stays
// selected until they deliberately pick a different one (including back
// to "Custom", which is a real, explicit choice, not an automatic reset).
function onPresetChange() {
  if (!props.editingRoad) return

  const preset = ROAD_PRESETS.find((p) => p.id === props.editingRoad!.preset)
  if (!preset) return

  if (preset.color != null) props.editingRoad.color = preset.color
  if (preset.width != null) props.editingRoad.width = preset.width
  if (preset.opacity != null) props.editingRoad.opacity = preset.opacity
  if (preset.dashPattern != null) props.editingRoad.dashPattern = preset.dashPattern
}
</script>

<template>
  <Transition
    enter-from-class="translate-x-full opacity-0"
    enter-active-class="transition duration-200"
    leave-to-class="translate-x-full opacity-0"
    leave-active-class="transition duration-200"
  >
    <div
      v-if="open && editingRoad"
      class="eldra-ornate-panel eldra-glass-surface isolate fixed bottom-6 right-6 z-30 w-80 rounded-none border p-5"
    >
      <span class="eldra-ornament-frame" aria-hidden="true" />
      <div class="mb-3 flex items-center justify-between">
        <h2 class="eldra-display text-sm uppercase text-eldra-text">
          Road
        </h2>

        <button
          type="button"
          class="text-eldra-text-faint transition hover:text-white"
          aria-label="Close road editor"
          @click="emit('close')"
        >
          <UIcon
            name="i-lucide-x"
            class="h-4 w-4"
          />
        </button>
      </div>

      <div
        v-if="saveError"
        class="mb-3 rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200"
      >
        {{ saveError }}
      </div>

      <div>
        <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Name</label>
        <input
          v-model="editingRoad.name"
          type="text"
          placeholder="e.g. The Old King's Road"
          class="eldra-input w-full rounded-none px-4 py-2.5 text-sm placeholder-[#756a57]"
        >
      </div>

      <div class="mt-3 text-sm text-eldra-text-faint">
        Vertices: {{ vertexCount }}
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Road Type</label>
        <select
          v-model="editingRoad.preset"
          class="eldra-input w-full rounded-none px-3 py-1.5 text-sm text-eldra-accent-text"
          @change="onPresetChange"
        >
          <option
            v-for="preset in ROAD_PRESETS"
            :key="preset.id"
            :value="preset.id"
            class="bg-[#090909] text-eldra-accent-text"
          >
            {{ preset.label }}
          </option>
        </select>
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Style</div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Color</label>
            <input
              v-model="editingRoad.color"
              type="color"
              class="h-9 w-full cursor-pointer rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-1"
            >
          </div>

          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Width</label>
            <input
              v-model.number="editingRoad.width"
              type="number"
              min="1"
              max="20"
              step="1"
              class="eldra-input w-full rounded-none px-3 py-1.5 text-sm"
            >
          </div>

          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Opacity ({{ editingRoad.opacity.toFixed(2) }})</label>
            <input
              v-model.number="editingRoad.opacity"
              type="range"
              min="0"
              max="1"
              step="0.05"
              class="w-full"
            >
          </div>

          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Dash Pattern</label>
            <select
              v-model="editingRoad.dashPattern"
              class="eldra-input w-full rounded-none px-3 py-1.5 text-sm text-eldra-accent-text"
            >
              <option
                v-for="opt in DASH_PATTERN_OPTIONS"
                :key="opt.value"
                :value="opt.value"
                class="bg-[#090909] text-eldra-accent-text"
              >
                {{ opt.label }}
              </option>
            </select>
          </div>
        </div>
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <button
          type="button"
          class="w-full rounded-none border border-eldra-accent/18 bg-eldra-panel/50 px-3 py-2 text-xs font-medium text-eldra-text-faint transition hover:bg-eldra-accent/8"
          @click="emit('start-move')"
        >
          Move
        </button>
      </div>

      <div v-if="canManageVisibility" class="mt-4 border-t border-eldra-accent/22 pt-4">
        <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Visibility</div>

        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
            :class="visibility === 'world'
              ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
              : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
            @click="emit('set-visibility', 'world')"
          >
            Visible to Players
          </button>

          <button
            type="button"
            class="rounded-none border px-3 py-1.5 text-xs font-medium transition"
            :class="visibility === 'private'
              ? 'border-amber-400/45 bg-amber-400/16 text-amber-100'
              : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
            @click="emit('set-visibility', 'private')"
          >
            GM Only
          </button>
        </div>

        <p class="mt-2 text-xs leading-5 text-eldra-text-faint">
          Hides this road alone from Players. The rest of the map stays as visible as it already is.
        </p>
      </div>

      <div class="mt-4 flex gap-2">
        <button
          type="button"
          class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300 transition hover:bg-red-500/20"
          @click="emit('delete')"
        >
          Delete
        </button>

        <button
          type="button"
          class="eldra-button flex-1 rounded-none py-2.5 text-sm font-medium disabled:opacity-50"
          :disabled="saving || !editingRoad.name.trim()"
          @click="emit('save')"
        >
          {{ saving ? 'Saving…' : 'Save' }}
        </button>
      </div>
    </div>
  </Transition>
</template>
