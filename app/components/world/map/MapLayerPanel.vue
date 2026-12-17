<script setup lang="ts">
import type { SceneModel } from '~/lib/eldra/scene'

const props = withDefaults(defineProps<{
  open: boolean
  scene: SceneModel
  showTrigger?: boolean
  // Shared Layer Visibility pass -- Owner/GM-only control for hiding an
  // ENTIRE Scene-layer bucket (Image Overlays/Roads/Labels) from every
  // Player, distinct from the checkbox above (personal, client-side
  // only, never reaches the server). Reuses the EXACT same
  // maps.layer_visibility mechanism and effectiveObjectVisibility/
  // setObjectVisibility functions each individual object's own
  // "Visibility" section (MapRoadEditor.vue, MapLabelEditor.vue, ...)
  // already uses -- just keyed by the layer's own id instead of one
  // object's objectId. See index.vue's layerAudienceVisibility/
  // setLayerAudienceVisibility and server/api/.../layer-objects/
  // index.get.ts's "Shared Text layer visibility pass" for the read-side
  // enforcement this wires into.
  //
  // A layer with no entry in `layerVisibility` gets no control rendered
  // at all -- this is how `pins` (which has its own, separate
  // pin_default_visibility mechanism and never consults
  // maps.layer_visibility) is excluded without this component needing
  // to know which layer ids are "special".
  canManageVisibility?: boolean
  layerVisibility?: Record<string, 'world' | 'private'>
}>(), {
  showTrigger: true,
  canManageVisibility: false,
  layerVisibility: () => ({}),
})

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'toggle-layer', payload: { layerId: string; visible: boolean }): void
  (e: 'set-layer-visibility', payload: { layerId: string; visibility: 'world' | 'private' }): void
}>()

function onLayerToggle(layerId: string, event: Event) {
  const input = event.target as HTMLInputElement
  emit('toggle-layer', { layerId, visible: input.checked })
}

function setLayerVisibility(layerId: string, visibility: 'world' | 'private') {
  emit('set-layer-visibility', { layerId, visibility })
}
</script>

<template>
  <button
    v-if="props.showTrigger"
    type="button"
    class="eldra-map-control absolute bottom-6 left-[calc(var(--eldra-map-inset-left,0px)+1.5rem)] z-30 inline-flex items-center gap-2 rounded-none px-4 py-2 text-sm font-semibold"
    @click="emit('close')"
  >
    <UIcon
      name="i-lucide-layers-3"
      class="h-4 w-4 text-eldra-accent-text"
    />
    <span>Layers</span>
  </button>

  <Transition
    enter-from-class="-translate-x-full opacity-0"
    enter-active-class="transition duration-200"
    leave-to-class="-translate-x-full opacity-0"
    leave-active-class="transition duration-200"
  >
    <div
      v-if="open"
      class="eldra-ornate-panel eldra-glass-surface isolate absolute top-32 z-30 w-80 rounded-none border p-5 left-[calc(var(--eldra-map-inset-left,0px)+1rem)] transition-[left] duration-200"
    >
      <span class="eldra-ornament-frame" aria-hidden="true" />

      <h2 class="eldra-display text-sm uppercase text-eldra-text">
        Map Layers
      </h2>
      <span class="eldra-ornament-divider mt-2" aria-hidden="true" />

      <div class="mt-4 space-y-2">
        <div
          v-for="layer in props.scene.layers"
          :key="layer.id"
        >
          <label class="flex items-center gap-3 text-sm text-eldra-text-soft">
            <input
              :checked="layer.visible"
              :disabled="layer.locked"
              type="checkbox"
              @change="onLayerToggle(layer.id, $event)"
            >
            <span>{{ layer.label }}</span>
          </label>

          <div
            v-if="props.canManageVisibility && layer.id in props.layerVisibility"
            class="ml-7 mt-1.5 flex gap-1.5"
          >
            <button
              type="button"
              class="rounded-none border px-2 py-0.5 text-[11px] font-medium transition"
              :class="props.layerVisibility[layer.id] === 'world'
                ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
                : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
              @click="setLayerVisibility(layer.id, 'world')"
            >
              Visible to Players
            </button>

            <button
              type="button"
              class="rounded-none border px-2 py-0.5 text-[11px] font-medium transition"
              :class="props.layerVisibility[layer.id] === 'private'
                ? 'border-amber-400/45 bg-amber-400/16 text-amber-100'
                : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
              @click="setLayerVisibility(layer.id, 'private')"
            >
              GM Only
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
