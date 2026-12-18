<script setup lang="ts">
import WorldMediaPicker from '~/components/world/WorldMediaPicker.vue'
import { buildCardThumbnailUrl } from '~/lib/media/thumbnail-url'
import { resizeOverlayRect, scaleOverlayRectAboutCenter, type OverlayRect } from '~/lib/eldra/image-overlay'

type ImageOverlayDraft = {
  objectId: string
  name: string
  imageFileId: string
  imageUrl: string
  opacity: number
  // Placement in map-point space (the same space pins use). Edited here,
  // previewed live by the page, persisted only on Save.
  x: number
  y: number
  width: number
  height: number
  keepAspect: boolean
}

const props = defineProps<{
  open: boolean
  editingOverlay: ImageOverlayDraft | null
  worldId: string | number
  savingOverlay: boolean
  saveError: string
  // Non-error advisory (e.g. the image's real size could not be read).
  sizeNotice?: string
  // GM Visibility Controls pass. `visibility` is the EFFECTIVE value
  // (this overlay's own override if it has one, else the map's own
  // visibility) -- computed by the parent, which also owns the override
  // state (see index.vue's currentMapLayerVisibility). `canManageVisibility`
  // mirrors maps.vue's own Owner/GM-only gate (see
  // canManageMapVisibility's header) -- hidden entirely for a
  // Worldbuilder, who can author this overlay's content but whose save
  // here would always 403.
  canManageVisibility?: boolean
  visibility?: 'world' | 'private'
}>()

const emit = defineEmits<{
  close: []
  save: []
  remove: []
  duplicate: []
  'fit-to-map': []
  'set-visibility': [value: 'world' | 'private']
}>()

const pickerOpen = ref(false)

function cleanText(value: any) {
  return String(value ?? '').trim()
}

// `previewUrl` (and `editingOverlay.imageUrl` it reads) is the REAL
// overlay reference -- what gets saved and what the Scene Graph renderer
// actually draws on the map at full resolution (WorldMapLeaflet.client.vue),
// so it is never replaced with a derivative; "do not alter intentional
// map rendering" applies directly to it. `dialogPreviewUrl` is a
// SEPARATE, display-only value, used ONLY by this dialog's own small
// (h-40) thumbnail below -- owner production acceptance follow-up: that
// thumbnail previously rendered `previewUrl` directly, so simply picking
// an image to preview it in this dialog (before Save) downloaded the
// full original purely for a 160px-tall preview.
const previewUrl = computed(() => cleanText(props.editingOverlay?.imageUrl))
const dialogPreviewUrl = computed(() => buildCardThumbnailUrl(previewUrl.value))
const dialogPreviewFailed = ref(false)
const overlayLabel = computed(() => cleanText(props.editingOverlay?.name) || 'Image Overlay')

watch(previewUrl, () => {
  dialogPreviewFailed.value = false
})

function fileIdFrom(file: any) {
  return cleanText(
    file?.id ??
    file?.fileId ??
    file?.file_id ??
    file?.directusFileId ??
    file?.directus_file_id ??
    file?.data?.id ??
    ''
  )
}

function fileUrlFrom(file: any) {
  return cleanText(
    file?.url ??
    file?.imageUrl ??
    file?.image_url ??
    file?.assetUrl ??
    file?.asset_url ??
    file?.data?.url ??
    ''
  )
}

function fileTitleFrom(file: any, fileId: string) {
  return cleanText(
    file?.title ??
    file?.filename_download ??
    file?.filename ??
    file?.name ??
    file?.data?.title ??
    ''
  ) || fileId
}

function selectImage(file: any) {
  if (!props.editingOverlay) return

  const nextFileId = fileIdFrom(file)
  const nextImageUrl = fileUrlFrom(file)

  // Only a real media-gallery file id is accepted -- the overlay stores a
  // file REFERENCE, never an arbitrary URL. `imageUrl` here is just the
  // picker's own preview URL until the server hands back the gated one.
  if (!nextFileId) return

  props.editingOverlay.imageFileId = nextFileId
  props.editingOverlay.imageUrl = nextImageUrl
  // The untouched default name is replaced by the picked file's title, so
  // several overlays stay tellable apart in the Layers panel.
  if (!cleanText(props.editingOverlay.name) || cleanText(props.editingOverlay.name) === 'Image Overlay') {
    props.editingOverlay.name = fileTitleFrom(file, nextFileId) || 'Image Overlay'
  }
}

function clearImage() {
  if (!props.editingOverlay) return

  props.editingOverlay.imageFileId = ''
  props.editingOverlay.imageUrl = ''
}

function removeOverlay() {
  emit('remove')
}

function currentRect(): OverlayRect | null {
  const d = props.editingOverlay
  if (!d) return null
  return { x: Number(d.x) || 0, y: Number(d.y) || 0, width: Number(d.width) || 0, height: Number(d.height) || 0 }
}

function applyRect(rect: OverlayRect) {
  const d = props.editingOverlay
  if (!d) return
  d.x = Math.round(rect.x * 100) / 100
  d.y = Math.round(rect.y * 100) / 100
  d.width = Math.round(rect.width * 100) / 100
  d.height = Math.round(rect.height * 100) / 100
}

// Width/height edits keep the aspect ratio unless the author switched
// "Keep aspect ratio" off.
function onSizeInput(dimension: 'width' | 'height', event: Event) {
  const rect = currentRect()
  const value = Number((event.target as HTMLInputElement).value)
  if (!rect || !Number.isFinite(value) || value <= 0) return
  applyRect({ ...rect, ...resizeOverlayRect(rect, { [dimension]: value }, props.editingOverlay?.keepAspect !== false) })
}

function onPositionInput(axis: 'x' | 'y', event: Event) {
  const rect = currentRect()
  const value = Number((event.target as HTMLInputElement).value)
  if (!rect || !Number.isFinite(value)) return
  applyRect({ ...rect, [axis]: value })
}

function scaleBy(factor: number) {
  const rect = currentRect()
  if (rect) applyRect(scaleOverlayRectAboutCenter(rect, factor))
}
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="translate-x-full opacity-0"
      enter-active-class="transition duration-200"
      leave-to-class="translate-x-full opacity-0"
      leave-active-class="transition duration-200"
    >
      <div
        v-if="open && editingOverlay"
        class="eldra-ornate-panel eldra-glass-surface isolate fixed right-0 top-0 z-40 h-full w-[420px] border-l"
      >
        <span class="eldra-ornament-frame" aria-hidden="true" />
        <div class="flex h-full flex-col">
          <header class="relative px-6 pb-5 pt-6">
            <div class="text-xs uppercase tracking-[0.35em] text-eldra-text-faint">
              Image Overlay
            </div>
            <div class="mt-2 flex items-start justify-between gap-4">
              <div>
                <h2 class="eldra-display text-2xl text-white">
                  {{ cleanText(editingOverlay.objectId) ? 'Edit Overlay' : 'Create Overlay' }}
                </h2>
                <p class="mt-1 text-sm text-eldra-text-faint">
                  Each overlay is its own object: its own image, size, position and opacity.
                </p>
              </div>

              <button
                type="button"
                class="rounded-none border border-eldra-accent/24 px-3 py-2 text-sm text-eldra-text-soft transition hover:bg-eldra-accent/10 hover:text-white"
                @click="emit('close')"
              >
                Close
              </button>
            </div>
            <span class="eldra-ornament-divider absolute inset-x-6 bottom-0" aria-hidden="true" />
          </header>

          <div class="flex-1 overflow-y-auto px-5 py-5">
            <div class="space-y-5">
              <div v-if="sizeNotice" class="rounded-none border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100" role="status" data-testid="overlay-size-notice">
                {{ sizeNotice }}
              </div>
              <div v-if="saveError" class="rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                {{ saveError }}
              </div>

              <div>
                <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Name</label>
                <input
                  v-model="editingOverlay.name"
                  type="text"
                  placeholder="e.g. Province Banner"
                  class="eldra-input w-full rounded-none px-4 py-2.5 text-sm placeholder-[#756a57]"
                >
              </div>

              <div>
                <div class="mb-1.5 flex items-center justify-between gap-3">
                  <label class="block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Opacity</label>
                  <span class="text-xs text-eldra-text-faint">{{ Math.round((editingOverlay.opacity || 0) * 100) }}%</span>
                </div>
                <input
                  v-model.number="editingOverlay.opacity"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  class="w-full"
                >
              </div>

              <div>
                <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Image</label>

                <div
                  v-if="previewUrl"
                  class="eldra-image-frame relative mb-3 h-40 overflow-hidden rounded-none border bg-black/20"
                >
                  <div
                    v-if="dialogPreviewFailed"
                    class="flex h-full items-center justify-center px-3 text-center text-[11px] uppercase tracking-wide text-eldra-text-faint"
                  >
                    Preview unavailable
                  </div>
                  <img
                    v-else
                    :key="previewUrl"
                    :src="dialogPreviewUrl"
                    :alt="overlayLabel"
                    class="h-full w-full object-cover"
                    @error="dialogPreviewFailed = true"
                  >
                </div>

                <div class="flex flex-wrap gap-2">
                  <button
                    type="button"
                    class="eldra-button rounded-none px-4 py-2 text-sm font-semibold"
                    @click="pickerOpen = true"
                  >
                    {{ previewUrl ? 'Change Image' : 'Choose / Upload Image' }}
                  </button>

                  <button
                    v-if="previewUrl"
                    type="button"
                    class="rounded-none border border-eldra-accent/24 bg-eldra-panel/72 px-4 py-2 text-sm font-semibold text-eldra-text-strong"
                    @click="clearImage"
                  >
                    Clear
                  </button>
                </div>

                <div
                  v-if="previewUrl"
                  class="mt-3 rounded-none border border-eldra-accent/12 bg-[rgba(4,8,14,0.40)] p-4"
                >
                  <div class="text-[10px] uppercase tracking-[0.2em] text-eldra-text-faint">
                    Selected
                  </div>
                  <div class="mt-2 break-words text-sm font-semibold text-eldra-text-strong">
                    {{ overlayLabel }}
                  </div>
                  <div class="mt-2 break-all text-xs text-eldra-text-faint">
                    {{ cleanText(editingOverlay.imageFileId) || previewUrl }}
                  </div>
                </div>

                <div
                  v-else
                  class="mt-3 rounded-none border border-dashed border-eldra-accent/22 bg-[rgba(4,8,14,0.34)] p-4 text-sm leading-6 text-eldra-text-faint"
                >
                  Select or upload a single image to represent the overlay.
                </div>
              </div>

              <div class="space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <label class="block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Size &amp; Position</label>
                  <label class="flex items-center gap-2 text-xs text-eldra-text-faint">
                    <input v-model="editingOverlay.keepAspect" type="checkbox">
                    Keep aspect ratio
                  </label>
                </div>

                <div class="grid grid-cols-2 gap-3">
                  <label class="text-xs text-eldra-text-faint">
                    Width
                    <input
                      :value="editingOverlay.width"
                      type="number"
                      min="8"
                      step="1"
                      class="eldra-input mt-1 w-full rounded-none px-3 py-2 text-sm"
                      @change="onSizeInput('width', $event)"
                    >
                  </label>
                  <label class="text-xs text-eldra-text-faint">
                    Height
                    <input
                      :value="editingOverlay.height"
                      type="number"
                      min="8"
                      step="1"
                      class="eldra-input mt-1 w-full rounded-none px-3 py-2 text-sm"
                      @change="onSizeInput('height', $event)"
                    >
                  </label>
                  <label class="text-xs text-eldra-text-faint">
                    X
                    <input
                      :value="editingOverlay.x"
                      type="number"
                      step="1"
                      class="eldra-input mt-1 w-full rounded-none px-3 py-2 text-sm"
                      @change="onPositionInput('x', $event)"
                    >
                  </label>
                  <label class="text-xs text-eldra-text-faint">
                    Y
                    <input
                      :value="editingOverlay.y"
                      type="number"
                      step="1"
                      class="eldra-input mt-1 w-full rounded-none px-3 py-2 text-sm"
                      @change="onPositionInput('y', $event)"
                    >
                  </label>
                </div>

                <div class="flex flex-wrap gap-2">
                  <button type="button" class="rounded-none border border-eldra-accent/24 bg-eldra-panel/72 px-3 py-1.5 text-xs font-semibold text-eldra-text-strong" @click="scaleBy(0.9)">
                    Smaller
                  </button>
                  <button type="button" class="rounded-none border border-eldra-accent/24 bg-eldra-panel/72 px-3 py-1.5 text-xs font-semibold text-eldra-text-strong" @click="scaleBy(1.1)">
                    Larger
                  </button>
                  <button type="button" class="rounded-none border border-eldra-accent/24 bg-eldra-panel/72 px-3 py-1.5 text-xs font-semibold text-eldra-text-strong" @click="emit('fit-to-map')">
                    Fit to map
                  </button>
                </div>

                <p class="text-xs leading-5 text-eldra-text-faint">
                  To move this overlay, choose the Move tool, then drag it (or select it from the Layers panel first).
                </p>
              </div>

              <div
                v-if="canManageVisibility && cleanText(editingOverlay.objectId)"
                class="border-t border-eldra-accent/22 pt-4"
              >
                <label class="mb-1.5 block text-xs uppercase tracking-[0.25em] text-eldra-text-faint">Visibility</label>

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
                  Hides this overlay alone from Players. The rest of the map stays as visible as it already is.
                </p>
              </div>
            </div>
          </div>

          <div class="border-t border-eldra-accent/22 p-5">
            <div class="flex gap-3">
              <button
                type="button"
                class="eldra-button flex-1 rounded-none py-2.5 text-sm"
                @click="emit('close')"
              >
                Cancel
              </button>

              <button
                v-if="cleanText(editingOverlay.objectId)"
                type="button"
                class="rounded-none border border-eldra-accent/24 bg-eldra-panel/72 px-4 py-2.5 text-sm font-medium text-eldra-text-strong"
                @click="emit('duplicate')"
              >
                Duplicate
              </button>

              <button
                v-if="cleanText(editingOverlay.objectId)"
                type="button"
                class="rounded-none border border-red-400/20 bg-red-500/10 px-4 py-2.5 text-sm font-medium text-red-100 transition hover:bg-red-500/20"
                @click="removeOverlay"
              >
                Remove
              </button>

              <button
                type="button"
                class="eldra-button flex-1 rounded-none py-2.5 text-sm font-medium disabled:opacity-50"
                :disabled="!previewUrl || savingOverlay"
                @click="emit('save')"
              >
                {{ savingOverlay ? 'Saving…' : (cleanText(editingOverlay.objectId) ? 'Update Overlay' : 'Create Overlay') }}
              </button>
            </div>
          </div>
        </div>

        <WorldMediaPicker
          v-model:open="pickerOpen"
          :world-id="worldId"
          title="Choose Overlay Image"
          select-label="Use Image"
          @select="selectImage"
        />
      </div>
    </Transition>
  </Teleport>
</template>
