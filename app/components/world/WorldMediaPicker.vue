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
//
// Production acceptance repair -- the actual browsing layout (folder
// tree / grid / details) now lives in the shared MediaBrowserPanel.vue,
// reused by the standalone Gallery, so both look and behave identically.
// This component keeps its OWN public props/emits unchanged (every
// existing consumer's contract is preserved) and keeps owning the
// nested-modal Teleport/FocusScope/Escape-capture behavior above, which
// is specific to being a modal overlay, not shared browsing UI.
import { FocusScope } from 'reka-ui'
import MediaBrowserPanel from '~/components/world/media/MediaBrowserPanel.vue'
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
// render here, since MediaBrowserPanel.vue's `toolbar-extra`/
// `details-actions` slots are simply left empty of them below).
// `activeWorldId` is '' whenever the picker is closed, which the
// composable's own `loadFiles`/`loadFolders` guards already treat as
// "nothing to load" -- so a worldId change while the picker is CLOSED
// causes zero requests (picker browsing must trigger zero work, not just
// zero usage scans -- and this component never calls a usage endpoint at
// all), and opening it (worldId flipping from '' to the real id) is what
// actually triggers the first load.
const activeWorldId = computed(() => (props.open ? cleanText(props.worldId) : ''))
const browser = useMediaBrowser(activeWorldId)

// MEDIA PICKER REGRESSION -- Items/Spells "Change Image" opens blank.
// useMediaBrowser's own worldId watcher (see its header comment) only
// fires on a CHANGE, which is exactly right for every OTHER caller here:
// they all mount CLOSED (activeWorldId starts '') and activeWorldId only
// becomes the real id once the user clicks to open this picker, a genuine
// change the composable's watcher catches correctly. StudioEntityEditor's
// `autoOpenImagePicker` (driven by the category-page "Change Image" card
// action) is the one caller that can mount this component ALREADY open --
// `open` is already `true` the moment this component's own setup() runs,
// so activeWorldId never "changes" from '' to the real id, the
// composable's internal watcher never fires, and the picker was left
// permanently empty with no error (no fetch ever attempted, so no loading
// or error state to show either -- just the toolbar/frame with nothing
// underneath). One conditional call here, mirroring the explicit initial
// load app/pages/worlds/[id]/media.vue's own Gallery already does for the
// identical reason, closes exactly this gap -- harmless for every other
// caller, since activeWorldId is '' for all of them at this point, and
// loadFolders/refresh both no-op on an empty worldId (see their own
// `if (!world) return` guards in useMediaBrowser.ts).
if (activeWorldId.value) {
  browser.loadFolders()
  browser.refresh()
}

const selectedFile = ref<MediaFile | null>(null)

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value)
})

function close() {
  isOpen.value = false
  selectedFile.value = null
}

// Original selected file object/id is emitted unchanged -- browsing or
// previewing never mutates it, and this is the ONLY place a 'select'
// event is emitted (explicit "Use This Image" click, or a deliberate
// double-click -- never a single click/highlight alone). Preserved
// exactly as this component's previous `selectFile` -- every existing
// consumer's contract (the 'select' event shape) is unchanged.
function confirmSelection(file: MediaFile | null = selectedFile.value) {
  if (!file) return
  emit('select', file)
  close()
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

// `immediate: true` -- the same auto-open gap as activeWorldId's own
// initial-load call above: StudioEntityEditor's `autoOpenImagePicker` can
// mount this component with `open` already `true`, which is never a
// "change" without this, leaving Escape unable to close an auto-opened
// picker. A harmless no-op for every other caller (mounts with
// `open === false`, so this only ever removes a listener that was never
// added).
watch(
  () => props.open,
  (value) => {
    if (typeof window === 'undefined') return

    if (value) {
      window.addEventListener('keydown', onCaptureKeydown, { capture: true })
    } else {
      window.removeEventListener('keydown', onCaptureKeydown, { capture: true })
    }
  },
  { immediate: true }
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
          <MediaBrowserPanel
            v-model="selectedFile"
            :browser="browser"
            mode="picker"
            :title="title"
            description="Pick an existing image or upload a new one."
            @activate="confirmSelection"
          >
            <template #toolbar-extra>
              <button
                type="button"
                class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)] hover:text-white"
                @click="close"
              >
                Close
              </button>
            </template>

            <template #details-actions="{ file }">
              <button
                type="button"
                class="eldra-button w-full rounded-none px-4 py-3 text-sm font-semibold"
                @click="confirmSelection(file)"
              >
                {{ selectLabel }}
              </button>
            </template>

            <template #empty-details>
              Select an image to preview it, then insert it into the article.
              Double-clicking an image inserts it immediately.
            </template>
          </MediaBrowserPanel>
        </div>
        </FocusScope>
      </div>
    </Transition>
  </Teleport>
</template>
