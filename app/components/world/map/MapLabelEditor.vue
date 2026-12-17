<script setup lang="ts">
// Text/Labels layer. Follows MapRoadEditor.vue's own documented reference
// pattern for Scene Graph object editors exactly: the parent page owns a
// small lifted draft object (text + style fields) and passes it down,
// this component mutates it directly via v-model; nothing here talks to
// persistence directly -- the parent's existing Scene Layer Object sync
// path (writeSceneLayerObjectsForMap, via saveLabelEditor) handles that
// on `save`. Backs BOTH authoring a brand new Label (Text tool) and
// editing an existing one (Select tool) -- see index.vue's own
// editingLabelDraft/isNewLabelDraft header comment for why one draft
// shape covers both.
import {
  MAP_LABEL_FONT_FAMILIES,
  MAP_LABEL_FONT_SIZE_MAX,
  MAP_LABEL_FONT_SIZE_MIN,
  MAP_LABEL_HALO_WIDTH_MAX,
  MAP_LABEL_HALO_WIDTH_MIN,
  MAP_LABEL_LETTER_SPACING_MAX,
  MAP_LABEL_LETTER_SPACING_MIN,
  MAP_LABEL_OPACITY_MAX,
  MAP_LABEL_OPACITY_MIN,
  MAP_LABEL_ROTATION_MAX,
  MAP_LABEL_ROTATION_MIN,
  MAP_LABEL_TEXT_MAX_LENGTH,
  type MapLabelAlign,
  type MapLabelStyle
} from '~/lib/eldra/map-label'

type LabelDraft = MapLabelStyle & {
  objectId: string
  text: string
  x: number
  y: number
}

const props = defineProps<{
  open: boolean
  isNew: boolean
  editingLabel: LabelDraft | null
  saving: boolean
  saveError?: string
  moveActive: boolean
  // GM Visibility Controls pass -- see MapRoadEditor.vue's identical
  // props for the full rationale (effective value computed by the
  // parent; Owner/GM-only gate).
  canManageVisibility?: boolean
  visibility?: 'world' | 'private'
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'save'): void
  (e: 'delete'): void
  (e: 'duplicate'): void
  (e: 'start-move'): void
  (e: 'cancel-move'): void
  (e: 'confirm-move'): void
  (e: 'set-visibility', value: 'world' | 'private'): void
}>()

const ALIGN_OPTIONS: { label: string; value: MapLabelAlign; icon: string }[] = [
  { label: 'Left', value: 'left', icon: 'i-lucide-align-left' },
  { label: 'Center', value: 'center', icon: 'i-lucide-align-center' },
  { label: 'Right', value: 'right', icon: 'i-lucide-align-right' }
]

const haloEnabled = computed({
  get: () => props.editingLabel?.haloColor != null,
  set: (value: boolean) => {
    if (!props.editingLabel) return
    props.editingLabel.haloColor = value ? '#09111a' : null
  }
})
</script>

<template>
  <Transition
    enter-from-class="translate-x-full opacity-0"
    enter-active-class="transition duration-200"
    leave-to-class="translate-x-full opacity-0"
    leave-active-class="transition duration-200"
  >
    <div
      v-if="open && editingLabel"
      class="eldra-ornate-panel eldra-glass-surface isolate fixed bottom-6 right-6 z-30 w-80 max-h-[calc(100vh-6rem)] overflow-y-auto rounded-none border p-5"
    >
      <span class="eldra-ornament-frame" aria-hidden="true" />
      <div class="mb-3 flex items-center justify-between">
        <h2 class="eldra-display text-sm uppercase text-eldra-text">
          {{ isNew ? 'New Label' : 'Label' }}
        </h2>

        <button
          type="button"
          class="text-eldra-text-faint transition hover:text-white"
          aria-label="Close label editor"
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

      <div v-if="moveActive" class="mb-3 rounded-none border border-eldra-accent/30 bg-eldra-accent/10 px-3 py-2 text-xs text-eldra-accent-text">
        Click the map to move this label.
        <div class="mt-2 flex gap-2">
          <button
            type="button"
            class="rounded-none border border-eldra-accent/22 bg-eldra-panel/50 px-2 py-1 text-xs"
            @click="emit('cancel-move')"
          >
            Cancel
          </button>
          <button
            type="button"
            class="eldra-button rounded-none px-2 py-1 text-xs"
            @click="emit('confirm-move')"
          >
            Done
          </button>
        </div>
      </div>

      <div>
        <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Text</label>
        <textarea
          v-model="editingLabel.text"
          rows="3"
          :maxlength="MAP_LABEL_TEXT_MAX_LENGTH"
          placeholder="e.g. The Whispering Woods"
          class="eldra-input w-full resize-none rounded-none px-4 py-2.5 text-sm placeholder-[#756a57]"
        />
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Font</div>

        <select
          v-model="editingLabel.fontFamily"
          class="eldra-input w-full rounded-none px-3 py-1.5 text-sm text-eldra-accent-text"
        >
          <option
            v-for="font in MAP_LABEL_FONT_FAMILIES"
            :key="font.id"
            :value="font.id"
            class="bg-[#090909] text-eldra-accent-text"
          >
            {{ font.label }}
          </option>
        </select>

        <div class="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Size ({{ editingLabel.fontSize }})</label>
            <input
              v-model.number="editingLabel.fontSize"
              type="range"
              :min="MAP_LABEL_FONT_SIZE_MIN"
              :max="MAP_LABEL_FONT_SIZE_MAX"
              step="1"
              class="w-full"
            >
          </div>

          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Color</label>
            <input
              v-model="editingLabel.color"
              type="color"
              class="h-9 w-full cursor-pointer rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-1"
            >
          </div>
        </div>

        <div class="mt-3 flex gap-2">
          <button
            type="button"
            class="flex-1 rounded-none border px-2 py-1.5 text-xs font-bold transition"
            :class="editingLabel.bold
              ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
              : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
            @click="editingLabel.bold = !editingLabel.bold"
          >
            Bold
          </button>
          <button
            type="button"
            class="flex-1 rounded-none border px-2 py-1.5 text-xs italic transition"
            :class="editingLabel.italic
              ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
              : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
            @click="editingLabel.italic = !editingLabel.italic"
          >
            Italic
          </button>
        </div>

        <div class="mt-3 flex gap-2">
          <button
            v-for="opt in ALIGN_OPTIONS"
            :key="opt.value"
            type="button"
            class="flex flex-1 items-center justify-center rounded-none border px-2 py-1.5 transition"
            :class="editingLabel.align === opt.value
              ? 'border-eldra-accent/45 bg-eldra-accent/16 text-eldra-text-strong'
              : 'border-eldra-accent/18 bg-eldra-panel/50 text-eldra-text-faint hover:bg-eldra-accent/8'"
            :aria-label="opt.label"
            :aria-pressed="editingLabel.align === opt.value"
            @click="editingLabel.align = opt.value"
          >
            <UIcon :name="opt.icon" class="h-4 w-4" />
          </button>
        </div>
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <div class="mb-2 text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Transform</div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Rotation ({{ editingLabel.rotation }}°)</label>
            <input
              v-model.number="editingLabel.rotation"
              type="range"
              :min="MAP_LABEL_ROTATION_MIN"
              :max="MAP_LABEL_ROTATION_MAX"
              step="1"
              class="w-full"
            >
          </div>

          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Letter Spacing ({{ editingLabel.letterSpacing }})</label>
            <input
              v-model.number="editingLabel.letterSpacing"
              type="range"
              :min="MAP_LABEL_LETTER_SPACING_MIN"
              :max="MAP_LABEL_LETTER_SPACING_MAX"
              step="1"
              class="w-full"
            >
          </div>
        </div>
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <div class="mb-2 flex items-center justify-between">
          <div class="text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Halo</div>
          <label class="inline-flex items-center gap-2 text-xs text-eldra-text-faint">
            <input v-model="haloEnabled" type="checkbox">
            Enabled
          </label>
        </div>

        <div v-if="haloEnabled" class="grid grid-cols-2 gap-3">
          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Color</label>
            <input
              v-model="editingLabel.haloColor"
              type="color"
              class="h-9 w-full cursor-pointer rounded-none border border-eldra-accent/22 bg-eldra-panel/72 p-1"
            >
          </div>

          <div>
            <label class="mb-1 block text-xs text-eldra-text-faint">Width ({{ editingLabel.haloWidth }})</label>
            <input
              v-model.number="editingLabel.haloWidth"
              type="range"
              :min="MAP_LABEL_HALO_WIDTH_MIN"
              :max="MAP_LABEL_HALO_WIDTH_MAX"
              step="1"
              class="w-full"
            >
          </div>
        </div>
      </div>

      <div class="mt-4 border-t border-eldra-accent/22 pt-4">
        <label class="mb-1 block text-xs text-eldra-text-faint">Opacity ({{ editingLabel.opacity.toFixed(2) }})</label>
        <input
          v-model.number="editingLabel.opacity"
          type="range"
          :min="MAP_LABEL_OPACITY_MIN"
          :max="MAP_LABEL_OPACITY_MAX"
          step="0.05"
          class="w-full"
        >
      </div>

      <!--
        Click-based Move, not native pointer-drag -- this pass deliberately
        did not implement drag-to-move; it reuses Pins' existing
        click-"Move"-then-click-the-map convention (see startMoveLabel in
        index.vue) to match every other object type's interaction model in
        this renderer, rather than introducing the first native-drag
        interaction for just Labels.
      -->
      <div v-if="!isNew" class="mt-4 border-t border-eldra-accent/22 pt-4">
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
          Hides this label alone from Players. The rest of the map stays as visible as it already is.
        </p>
      </div>

      <div class="mt-4 flex gap-2">
        <button
          v-if="!isNew"
          type="button"
          class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300 transition hover:bg-red-500/20"
          @click="emit('delete')"
        >
          Delete
        </button>

        <button
          v-if="!isNew"
          type="button"
          class="rounded-none border border-eldra-accent/18 bg-eldra-panel/50 px-3 py-2 text-sm text-eldra-text-faint transition hover:bg-eldra-accent/8"
          @click="emit('duplicate')"
        >
          Duplicate
        </button>

        <button
          type="button"
          class="eldra-button flex-1 rounded-none py-2.5 text-sm font-medium disabled:opacity-50"
          :disabled="saving || !editingLabel.text.trim()"
          @click="emit('save')"
        >
          {{ saving ? 'Saving…' : 'Save' }}
        </button>
      </div>
    </div>
  </Transition>
</template>
