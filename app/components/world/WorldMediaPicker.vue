<script setup lang="ts">
// PAGE BACKGROUND PICKER UX CORRECTION -- this overlay previously had no
// focus management of its own at all, which only became a visible
// problem once it could be opened nested inside another dialog
// (WorldPagePresentationPanel.vue, inside WorldPageCustomizeButton.vue's
// UModal). Reka-UI's UModal traps Tab focus to its OWN content and sets
// `document.body.style.pointerEvents = 'none'` while open (confirmed by
// reading node_modules/reka-ui/dist/FocusScope/FocusScope.js and
// DismissableLayer.js directly, not assumed) -- neither mechanism has
// any way to know a plain Teleport like this one is covering it, so
// without this, Tab could never reach this dialog at all, and clicks
// on it could silently fail to register.
//
// `FocusScope` is reka-ui's own public primitive (the same one Reka-UI's
// own DialogContentImpl uses internally for every Dialog/Modal), and
// mounting a SECOND `trapped` FocusScope automatically pauses whichever
// one was previously active (reka-ui/dist/FocusScope/stack.js's own
// stack) -- so wrapping this dialog's content in one, rather than
// inventing a parallel mechanism, is what makes Tab/focus behave
// correctly while nested, using Reka-UI's own existing convention for
// exactly this situation. It is harmless when this picker is used
// standalone (its only other current context) -- there is no outer
// FocusScope to pause, and loop/trapped are a correct default.
import { FocusScope } from 'reka-ui'
import { useMediaBrowser } from '~/composables/useMediaBrowser'
import type { MediaFile } from '~/composables/useMediaBrowser'

const props = withDefaults(defineProps<{
  open: boolean
  worldId: string | number
  title?: string
  selectLabel?: string
}>(), {
  title: 'Choose Image',
  selectLabel: 'Select Image'
})

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'select', file: MediaFile): void
}>()

function cleanText(value: any) {
  return String(value || '').trim()
}

// Unified Gallery Pass 2, Section A -- this picker is a thin host on top
// of the SAME useMediaBrowser composable the Gallery uses, now with
// folder NAVIGATION (never management -- no New/Rename/Move controls
// render here). `activeWorldId` is '' whenever the picker is closed,
// which the composable's own `loadFiles`/`loadFolders` guards already
// treat as "nothing to load" -- so a worldId change while the picker is
// CLOSED causes zero requests (picker browsing must trigger zero work,
// not just zero usage scans), and opening it (worldId flipping from ''
// to the real id) is what actually triggers the first load, exactly like
// this component's own previous `watch(() => props.open, ..., {immediate})`
// did before this extraction.
const activeWorldId = computed(() => (props.open ? cleanText(props.worldId) : ''))
const browser = useMediaBrowser(activeWorldId)

const uploadInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<MediaFile | null>(null)

// Tracks which file id's side-panel preview has actually finished
// loading. Compared against `selectedFile.id` (never set eagerly on
// selection) so rapidly switching the selection cannot display the
// PREVIOUS file's already-loaded image as if it were the current one --
// selecting a new file immediately makes this comparison false again,
// showing the loading placeholder, until the new image's own `load`
// event fires. Combined with `:key="selectedFile.id"` on the `<img>`
// itself (forces the DOM node to be recreated per selection, so the
// browser never paints a prior element's old pixels under a new `src`),
// this is a structural guarantee, not a timing-dependent flag.
const sidePreviewLoadedId = ref<string | null>(null)

function onSidePreviewLoad(file: MediaFile) {
  sidePreviewLoadedId.value = file.id
}

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value)
})

function close() {
  isOpen.value = false
  selectedFile.value = null
}

function pickFile(file: MediaFile) {
  selectedFile.value = file
}

// Original selected file object/id is emitted unchanged -- browsing or
// previewing never mutates it, and this is the ONLY place a 'select'
// event is emitted (explicit "Use This Image" click, or a deliberate
// double-click -- never a single click/highlight alone).
function selectFile(file: MediaFile | null = selectedFile.value) {
  if (!file) return
  emit('select', file)
  close()
}

async function onUploadSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  if (!file) return

  const uploaded = await browser.upload(file)

  if (uploaded) {
    const uploadedId = cleanText(uploaded?.id)
    const found = uploadedId ? browser.files.value.find((item) => String(item.id) === uploadedId) : null
    selectedFile.value = found || uploaded || null
  }

  if (input) input.value = ''
}

function goToFolder(folderId: string) {
  browser.folderScope.value = folderId
}

// Escape must close ONLY this dialog, never save, and never let an
// outer dialog (e.g. Customize Page's own UModal) see the keystroke and
// close itself instead. A capture-phase window listener runs before
// Reka-UI's own bubble-phase Escape handling (also on `window`, via
// VueUse's onKeyStroke inside its DismissableLayer) -- stopping
// propagation here means that handler never fires at all while this is
// open, regardless of what other dialog happens to be underneath.
function onCaptureKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  close()
}

watch(
  () => props.open,
  (value) => {
    if (typeof window === 'undefined') return

    if (value) {
      window.addEventListener('keydown', onCaptureKeydown, { capture: true })
    } else {
      window.removeEventListener('keydown', onCaptureKeydown, { capture: true })
    }
  }
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onCaptureKeydown, { capture: true })
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-from-class="opacity-0"
      enter-active-class="transition duration-150"
      leave-to-class="opacity-0"
      leave-active-class="transition duration-150"
    >
      <div
        v-if="isOpen"
        class="fixed inset-0 z-[9999] bg-[#050505]/88 p-3 backdrop-blur-sm md:p-6"
        style="pointer-events: auto"
        @click.self="close"
      >
        <FocusScope as-child trapped loop>
        <div class="eldra-ornate-panel eldra-frame-corners mx-auto flex h-full max-h-[92vh] max-w-6xl flex-col overflow-hidden rounded-none border bg-[linear-gradient(to_bottom,rgba(16,14,10,0.98),rgba(7,6,4,0.98))] shadow-2xl">
          <header class="flex flex-wrap items-start justify-between gap-4 border-b border-[rgba(201,164,90,0.22)] px-5 py-4">
            <div>
              <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">World Media</div>
              <h2 class="mt-1 text-2xl font-semibold text-white">{{ title }}</h2>
              <p class="mt-1 text-sm text-[#9f9278]">
                Pick an existing image or upload a new one.
              </p>
            </div>

            <div class="flex items-center gap-2">
              <input
                ref="uploadInput"
                type="file"
                accept="image/*"
                class="hidden"
                @change="onUploadSelected"
              >

              <button
                type="button"
                class="eldra-button rounded-none px-4 py-2 text-sm disabled:opacity-50"
                :disabled="browser.uploading.value"
                @click="uploadInput?.click()"
              >
                {{ browser.uploading.value ? 'Uploading...' : 'Upload' }}
              </button>

              <button
                type="button"
                class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)] hover:text-white"
                @click="close"
              >
                Close
              </button>
            </div>
          </header>

          <!-- Folder navigation ONLY -- no New/Rename/Move controls here
               by design (see this file's own header comment). -->
          <div class="flex flex-wrap items-center gap-1 border-b border-[rgba(201,164,90,0.16)] px-5 py-2 text-xs text-[#9f9278]">
            <button
              type="button"
              class="rounded-none px-2 py-1 underline-offset-2 hover:underline"
              :class="browser.folderScope.value === 'all' ? 'text-[#fff7df]' : ''"
              @click="browser.folderScope.value = 'all'"
            >
              All Media
            </button>
            <span>/</span>
            <button
              type="button"
              class="rounded-none px-2 py-1 underline-offset-2 hover:underline"
              :class="browser.folderScope.value === 'unfiled' ? 'text-[#fff7df]' : ''"
              @click="browser.folderScope.value = 'unfiled'"
            >
              Unfiled
            </button>
            <template v-for="crumb in browser.breadcrumbs.value" :key="crumb.id">
              <span>/</span>
              <button
                type="button"
                class="rounded-none px-2 py-1 underline-offset-2 hover:underline"
                :class="browser.folderScope.value === crumb.id ? 'text-[#fff7df]' : ''"
                @click="goToFolder(crumb.id)"
              >
                {{ crumb.name }}
              </button>
            </template>

            <template v-if="browser.childFolders.value.length">
              <span class="px-1 text-[#6b6450]">|</span>
              <button
                v-for="folder in browser.childFolders.value"
                :key="folder.id"
                type="button"
                class="rounded-none px-2 py-1 underline-offset-2 hover:underline"
                @click="goToFolder(folder.id)"
              >
                {{ folder.name }}
              </button>
            </template>
          </div>

          <div class="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_320px]">
            <main class="min-h-0 overflow-y-auto p-5">
              <div class="mb-4 flex gap-2">
                <input
                  v-model="browser.search.value"
                  type="search"
                  placeholder="Search images..."
                  class="eldra-input w-full rounded-none px-4 py-3 text-sm"
                >

                <button
                  type="button"
                  class="eldra-button rounded-none px-4 py-3 text-sm"
                  @click="browser.refresh()"
                >
                  Refresh
                </button>
              </div>

              <div
                v-if="browser.error.value"
                class="mb-4 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200"
              >
                {{ browser.error.value }}
              </div>

              <div
                v-if="browser.loading.value"
                class="eldra-codex-soft rounded-none border border-[rgba(201,164,90,0.18)] p-8 text-center text-[#d8ceb8]"
              >
                Loading images...
              </div>

              <div
                v-else-if="!browser.files.value.length"
                class="eldra-codex-soft rounded-none border border-[rgba(201,164,90,0.18)] p-8 text-center"
              >
                <div class="text-lg font-semibold text-white">No images found</div>
                <p class="mt-2 text-sm text-[#9f9278]">Upload an image to use it here.</p>
              </div>

              <div v-else class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <button
                  v-for="file in browser.files.value"
                  :key="file.id"
                  type="button"
                  class="group overflow-hidden rounded-none border text-left transition"
                  :class="selectedFile?.id === file.id
                    ? 'border-[rgba(251,191,36,0.8)] bg-[rgba(201,164,90,0.14)]'
                    : 'border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.62)] hover:border-[rgba(201,164,90,0.48)] hover:bg-[rgba(201,164,90,0.10)]'"
                  @click="pickFile(file)"
                  @dblclick="selectFile(file)"
                >
                  <div v-if="browser.failedThumbnails.value.has(file.id)" class="flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 bg-black/30 px-3 text-center">
                    <span class="text-[11px] uppercase tracking-wide text-[#9f9278]">Preview unavailable</span>
                    <button
                      type="button"
                      class="eldra-button rounded-none px-2 py-1 text-[11px]"
                      @click.stop="browser.retryThumbnail(file)"
                    >
                      Retry
                    </button>
                  </div>
                  <img
                    v-else
                    :src="browser.thumbnailUrl(file)"
                    :alt="file.title || file.filename"
                    loading="lazy"
                    class="aspect-[4/3] w-full object-cover transition duration-200 group-hover:scale-[1.02]"
                    @error="browser.onThumbnailError(file)"
                  >

                  <div class="border-t border-[rgba(201,164,90,0.18)] p-3">
                    <div class="truncate text-sm font-semibold text-[#fff7df]">
                      {{ file.title || file.filename || file.id }}
                    </div>
                    <div class="mt-1 truncate text-xs text-[#9f9278]">
                      {{ file.filename || file.id }}
                    </div>
                  </div>
                </button>
              </div>

              <div v-if="browser.hasMore.value" class="mt-4 text-center">
                <button
                  type="button"
                  class="eldra-button rounded-none px-5 py-2 text-xs disabled:opacity-50"
                  :disabled="browser.loadingMore.value"
                  @click="browser.loadMore()"
                >
                  {{ browser.loadingMore.value ? 'Loading...' : 'Load More' }}
                </button>
              </div>
            </main>

            <aside class="min-h-0 border-t border-[rgba(201,164,90,0.22)] bg-black/20 p-5 md:border-l md:border-t-0">
              <template v-if="selectedFile">
                <div class="eldra-image-frame relative h-72 overflow-hidden rounded-none border bg-black/20">
                  <div
                    v-if="browser.failedThumbnails.value.has(selectedFile.id)"
                    class="flex h-full flex-col items-center justify-center gap-2 px-3 text-center"
                  >
                    <span class="text-[11px] uppercase tracking-wide text-[#9f9278]">Preview unavailable</span>
                    <button
                      type="button"
                      class="eldra-button rounded-none px-2 py-1 text-[11px]"
                      @click="browser.retryThumbnail(selectedFile)"
                    >
                      Retry
                    </button>
                  </div>
                  <template v-else>
                    <div
                      v-if="sidePreviewLoadedId !== selectedFile.id"
                      class="absolute inset-0 flex items-center justify-center text-xs text-[#9f9278]"
                    >
                      Loading preview...
                    </div>
                    <img
                      :key="selectedFile.id"
                      :src="browser.thumbnailUrl(selectedFile)"
                      :alt="selectedFile.title || selectedFile.filename"
                      class="h-full w-full object-contain transition-opacity duration-150"
                      :class="sidePreviewLoadedId === selectedFile.id ? 'opacity-100' : 'opacity-0'"
                      @load="onSidePreviewLoad(selectedFile)"
                      @error="browser.onThumbnailError(selectedFile)"
                    >
                  </template>
                </div>

                <div class="mt-4">
                  <div class="text-lg font-semibold text-[#fff7df]">
                    {{ selectedFile.title || selectedFile.filename }}
                  </div>
                  <div class="mt-1 break-all text-xs text-[#9f9278]">
                    {{ selectedFile.id }}
                  </div>
                </div>

                <div class="mt-4 grid gap-2 text-xs text-[#9f9278]">
                  <div>{{ selectedFile.type || 'image' }}</div>
                  <div>{{ browser.formatBytes(selectedFile.filesize) }}</div>
                  <div v-if="selectedFile.width || selectedFile.height">
                    {{ selectedFile.width || '?' }} × {{ selectedFile.height || '?' }}
                  </div>
                </div>

                <button
                  type="button"
                  class="eldra-button mt-5 w-full rounded-none px-4 py-3 text-sm font-semibold"
                  @click="selectFile()"
                >
                  {{ selectLabel }}
                </button>
              </template>

              <template v-else>
                <div class="eldra-codex-soft rounded-none border border-[rgba(201,164,90,0.18)] p-5 text-sm leading-7 text-[#9f9278]">
                  Select an image to preview it, then insert it into the article.
                  Double-clicking an image inserts it immediately.
                </div>
              </template>
            </aside>
          </div>
        </div>
        </FocusScope>
      </div>
    </Transition>
  </Teleport>
</template>
