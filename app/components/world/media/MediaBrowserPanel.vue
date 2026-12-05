<script setup lang="ts">
// Production acceptance repair -- ONE shared media-browser layout for
// both the standalone Gallery (app/pages/worlds/[id]/media.vue) and the
// modal Picker (WorldMediaPicker.vue). Previously, sharing only
// useMediaBrowser's DATA/fetch logic left each host free to build its
// own, differently-shaped UI around it (a horizontal folder-chip bar vs.
// a vertical tree; oversized control-heavy cards vs. compact ones) --
// exactly the "look and behave differently" gap the owner's acceptance
// pass reported. This component owns the actual LAYOUT (toolbar, folder
// tree, compact grid, selected-file details) so both hosts render
// identically; only the mode-specific ACTIONS differ, via the
// `details-actions` scoped slot and the `toolbar-extra` slot below.
//
// Deliberately NOT shared/owned here (stays in each host, per the task's
// own "keep mode-specific capabilities" instruction):
//   - Usage scanning/scheduling and the delete confirmation dialog --
//     Manager-only, driven entirely from the `details-actions` slot
//     content the host provides. Picker browsing must never trigger a
//     usage scan, which is trivially true here since this component
//     itself never calls the usage endpoints at all.
//   - Folder CREATE/RENAME dialogs -- the host still owns these (its own
//     UModal, name input, error text); this panel only renders the
//     trigger buttons (via `toolbar-extra`) and the folder tree/scope
//     navigation itself.
//   - Upload IS shared here (both modes allow it identically today), via
//     `browser.upload` directly.
import MediaFolderTreeItem from '~/components/world/media/MediaFolderTreeItem.vue'
import type { MediaFile, MediaFolder, useMediaBrowser } from '~/composables/useMediaBrowser'

type Browser = ReturnType<typeof useMediaBrowser>

const props = withDefaults(defineProps<{
  browser: Browser
  mode: 'manager' | 'picker'
  title: string
  description?: string
  modelValue: MediaFile | null
  // Manager-only presentation preferences (persisted by the host page,
  // see media.vue's own localStorage-backed useState pair). Picker never
  // passes these, so it stays pinned to the original grid/comfortable
  // look regardless of whatever the Manager's owner has saved -- purely
  // a CSS/layout concern, deliberately never touched by `browser.*`'s own
  // fetch/usage-scan watchers (those only react to worldId/folderScope/
  // search, see useMediaBrowser.ts), so switching either one can never
  // refetch files or start a usage scan.
  viewMode?: 'grid' | 'list'
  thumbnailSize?: 'compact' | 'comfortable'
  // Multi-select -- Manager-only (see the `mode === 'manager'` guard on
  // the checkbox markup below). Picker never passes this prop, so it
  // never renders a checkbox and this default is never consulted there.
  // The host (media.vue) owns the actual Set, not this component, so it
  // can clear it on World/folder/search changes without this panel
  // needing to know why -- same ownership split as viewMode/thumbnailSize.
  selectedIds?: Set<string>
}>(), {
  description: '',
  viewMode: 'grid',
  thumbnailSize: 'comfortable',
  selectedIds: () => new Set()
})

const emit = defineEmits<{
  (e: 'update:modelValue', file: MediaFile | null): void
  // 'activate': double-click (or Enter) on a grid card -- Picker treats
  // this as an immediate "use this image" confirmation (its existing
  // contract, preserved); Manager treats it as "open the full-size
  // preview." 'toggle-select': Manager-only checkbox toggle -- reports
  // which file changed; the host decides how to mutate its own
  // selection Set.
  (e: 'activate' | 'toggle-select', file: MediaFile): void
}>()

const uploadInput = ref<HTMLInputElement | null>(null)

async function onUploadSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return

  const uploaded = await props.browser.upload(file)

  // Mirrors the Picker's own previous behavior -- a successful upload
  // becomes the new selection, previewed immediately rather than left
  // for the user to find in the grid.
  if (uploaded) {
    const uploadedId = String(uploaded?.id || '')
    const found = uploadedId ? props.browser.files.value.find((item) => String(item.id) === uploadedId) : null
    emit('update:modelValue', (found as MediaFile) || uploaded || null)
  }

  if (input) input.value = ''
}

function selectFile(file: MediaFile) {
  emit('update:modelValue', file)
}

// ---------------------------------------------------------------------
// Folder tree -- recursive, expandable (MediaFolderTreeItem.vue), with
// "All Media"/"Unfiled" rendered as fixed virtual scopes ABOVE the real
// tree, visually distinct from it (their own section, not tree rows).
// ---------------------------------------------------------------------
const expandedFolders = ref<Set<string>>(new Set())

const childrenByParent = computed<Map<string | null, MediaFolder[]>>(() => {
  const map = new Map<string | null, MediaFolder[]>()
  for (const folder of props.browser.folders.value) {
    const key = folder.parentFolderId
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(folder)
  }
  return map
})

const rootFolders = computed(() => {
  const rows = childrenByParent.value.get(null) || []
  return rows.slice().sort((a, b) => a.name.localeCompare(b.name))
})

function expandAncestorsOf(folderId: string) {
  const byId = new Map(props.browser.folders.value.map((folder) => [folder.id, folder]))
  const next = new Set(expandedFolders.value)
  let current = byId.get(folderId)?.parentFolderId ?? null
  let guard = 0

  while (current && guard < 32) {
    next.add(current)
    current = byId.get(current)?.parentFolderId ?? null
    guard += 1
  }

  expandedFolders.value = next
}

watch(() => props.browser.folderScope.value, (scope) => {
  if (scope !== 'all' && scope !== 'unfiled') expandAncestorsOf(scope)
}, { immediate: true })

function toggleFolder(folderId: string) {
  const next = new Set(expandedFolders.value)
  if (next.has(folderId)) next.delete(folderId)
  else next.add(folderId)
  expandedFolders.value = next
}

// `browser` is a shared composable instance (useMediaBrowser's own public
// contract is a bag of refs the owning host is expected to set directly,
// e.g. `browser.folderScope.value = x`), not plain prop data -- lifted
// into a prop here so both hosts share one instance's state rather than
// each re-deriving navigation from scratch. eslint-disable, not a
// shallow-copy workaround, since copying would desync it from the very
// instance `browser.files`/`refresh()` etc. react to.
function goToFolder(folderId: string) {
  // eslint-disable-next-line vue/no-mutating-props -- see comment above
  props.browser.folderScope.value = folderId
  mobileFoldersOpen.value = false
}

function goToVirtualScope(scope: 'all' | 'unfiled') {
  // eslint-disable-next-line vue/no-mutating-props -- see comment above
  props.browser.folderScope.value = scope
  mobileFoldersOpen.value = false
}

// ---------------------------------------------------------------------
// Right-panel image swap -- same guard WorldMediaPicker.vue had before
// this extraction: compared against the CURRENT selection's id (never
// set eagerly) so rapidly re-selecting cannot paint a previous file's
// already-loaded pixels under the new file's src.
// ---------------------------------------------------------------------
const previewLoadedId = ref<string | null>(null)
function onPreviewLoad(file: MediaFile) {
  previewLoadedId.value = file.id
}

// Same shared-instance mutation as goToFolder/goToVirtualScope above --
// routed through a local computed (rather than a template v-model
// directly on `browser.search.value`) purely so the one eslint-disable
// comment lives in the script, not scattered into the template.
const searchValue = computed({
  get: () => props.browser.search.value,
  set: (value: string) => {
    // eslint-disable-next-line vue/no-mutating-props -- see goToFolder's comment above
    props.browser.search.value = value
  }
})

// Pure presentation, derived from the viewMode/thumbnailSize props above --
// no data/fetch implications, see those props' own comment.
const gridColsClass = computed(() => (props.thumbnailSize === 'compact'
  ? 'grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-6'
  : 'grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4'))

const listThumbSizeClass = computed(() => (props.thumbnailSize === 'compact' ? 'h-10 w-10' : 'h-14 w-14'))

const mobileFoldersOpen = ref(false)
const mobileDetailsOpen = ref(false)

watch(() => props.modelValue, (file) => {
  if (file) mobileDetailsOpen.value = true
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- Toolbar -->
    <div class="flex flex-wrap items-start justify-between gap-4 border-b border-[rgba(201,164,90,0.22)] px-5 py-4">
      <div>
        <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">World Media</div>
        <h2 class="mt-1 text-2xl font-semibold text-white">{{ title }}</h2>
        <p v-if="description" class="mt-1 text-sm text-[#9f9278]">{{ description }}</p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <input
          ref="uploadInput"
          type="file"
          accept="image/*"
          class="hidden"
          @change="onUploadSelected"
        >

        <slot name="toolbar-extra" />

        <button
          type="button"
          class="eldra-button rounded-none px-4 py-2 text-sm disabled:opacity-50"
          :disabled="browser.uploading.value"
          @click="uploadInput?.click()"
        >
          {{ browser.uploading.value ? 'Uploading...' : 'Upload' }}
        </button>

        <!-- Mobile-only drawer toggles -- folders/details become
             deliberate overlay panels below lg, rather than squeezing
             three columns into a narrow viewport. -->
        <button
          type="button"
          class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs text-[#d8ceb8] lg:hidden"
          @click="mobileFoldersOpen = true"
        >
          Folders
        </button>
        <button
          v-if="modelValue"
          type="button"
          class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs text-[#d8ceb8] lg:hidden"
          @click="mobileDetailsOpen = true"
        >
          Details
        </button>
      </div>
    </div>

    <!-- Breadcrumbs -- real ancestry only. "Unfiled" is a SIBLING virtual
         scope, never an ancestor of a real folder: it only appears when
         the scope itself IS 'unfiled', never alongside a real folder's
         own breadcrumb chain. -->
    <div class="flex flex-wrap items-center gap-1 border-b border-[rgba(201,164,90,0.16)] px-5 py-2 text-xs text-[#9f9278]">
      <button
        type="button"
        class="rounded-none px-2 py-1 underline-offset-2 hover:underline"
        :class="browser.folderScope.value === 'all' ? 'text-[#fff7df]' : ''"
        @click="goToVirtualScope('all')"
      >
        All Media
      </button>

      <template v-if="browser.folderScope.value === 'unfiled'">
        <span>/</span>
        <button type="button" class="rounded-none px-2 py-1 text-[#fff7df]">Unfiled</button>
      </template>

      <template v-else>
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
      </template>
    </div>

    <div class="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
      <!-- Folder tree (left, desktop) -->
      <aside class="hidden min-h-0 overflow-y-auto border-r border-[rgba(201,164,90,0.16)] p-3 lg:block">
        <ul class="space-y-1 text-sm">
          <li>
            <button
              type="button"
              class="w-full rounded-none px-2 py-1.5 text-left transition"
              :class="browser.folderScope.value === 'all' ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
              @click="goToVirtualScope('all')"
            >
              All Media
            </button>
          </li>
          <li>
            <button
              type="button"
              class="w-full rounded-none px-2 py-1.5 text-left transition"
              :class="browser.folderScope.value === 'unfiled' ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
              @click="goToVirtualScope('unfiled')"
            >
              Unfiled
            </button>
          </li>
        </ul>

        <div class="mt-4 text-[10px] uppercase tracking-[0.3em] text-[#6b6450]">Folders</div>
        <ul class="mt-2 space-y-1 text-sm">
          <MediaFolderTreeItem
            v-for="folder in rootFolders"
            :key="folder.id"
            :folder="folder"
            :depth="0"
            :children-by-parent="childrenByParent"
            :scope="browser.folderScope.value"
            :expanded="expandedFolders"
            @select="goToFolder"
            @toggle="toggleFolder"
          />
        </ul>
      </aside>

      <!-- Compact grid (center) -->
      <main class="min-h-0 overflow-y-auto p-5">
        <div class="mb-4 flex gap-2">
          <input
            v-model="searchValue"
            type="search"
            placeholder="Search filename, title, or description..."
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

        <div v-if="browser.error.value" class="mb-4 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {{ browser.error.value }}
        </div>

        <div v-if="browser.loading.value" class="eldra-codex-soft rounded-none border border-[rgba(201,164,90,0.18)] p-8 text-center text-[#d8ceb8]">
          Loading images...
        </div>

        <div v-else-if="!browser.files.value.length" class="eldra-codex-soft rounded-none border border-[rgba(201,164,90,0.18)] p-8 text-center">
          <div class="text-lg font-semibold text-white">No images found</div>
          <p class="mt-2 text-sm text-[#9f9278]">Upload an image to add it here.</p>
        </div>

        <!-- List view -- Manager-only (viewMode defaults to 'grid', which
             the Picker never overrides, see the prop's own comment). Same
             selection/activate contract as the grid below, just rows
             instead of cards. -->
        <div v-else-if="viewMode === 'list'" class="divide-y divide-[rgba(201,164,90,0.14)] border border-[rgba(201,164,90,0.18)]">
          <div
            v-for="file in browser.files.value"
            :key="file.id"
            class="flex w-full items-center gap-3 px-3 py-2 transition"
            :class="modelValue?.id === file.id
              ? 'bg-[rgba(201,164,90,0.14)]'
              : 'bg-[rgba(20,17,12,0.62)] hover:bg-[rgba(201,164,90,0.10)]'"
          >
            <!-- Multi-select checkbox -- Manager only, see `selectedIds`
                 prop comment. A sibling of the activation button below,
                 not nested inside it, so toggling it never also selects/
                 previews the file. -->
            <label
              v-if="mode === 'manager'"
              class="flex h-5 w-5 flex-none cursor-pointer items-center justify-center"
              @click.stop
            >
              <input
                type="checkbox"
                class="h-3.5 w-3.5"
                :checked="selectedIds.has(file.id)"
                :aria-label="`Select ${file.title || file.filename || file.id}`"
                @click.stop
                @change="emit('toggle-select', file)"
              >
            </label>

            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-3 text-left"
              @click="selectFile(file)"
              @dblclick="emit('activate', file)"
            >
              <div
                v-if="browser.failedThumbnails.value.has(file.id)"
                class="flex flex-none items-center justify-center bg-black/30 text-[9px] uppercase tracking-wide text-[#9f9278]"
                :class="listThumbSizeClass"
              >
                N/A
              </div>
              <img
                v-else
                :src="browser.thumbnailUrl(file)"
                :alt="file.title || file.filename"
                loading="lazy"
                class="flex-none rounded-none object-cover"
                :class="listThumbSizeClass"
                @error="browser.onThumbnailError(file)"
              >

              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-semibold text-[#fff7df]">
                  {{ file.title || file.filename || file.id }}
                </div>
                <div class="truncate text-xs text-[#9f9278]">{{ file.filename }}</div>
              </div>

              <div class="flex-none text-xs text-[#9f9278]">{{ browser.formatBytes(file.filesize) }}</div>
            </button>
          </div>
        </div>

        <!-- Grid view -- the original (and still default) layout. -->
        <div v-else class="grid" :class="gridColsClass">
          <div
            v-for="file in browser.files.value"
            :key="file.id"
            class="group relative overflow-hidden rounded-none border transition"
            :class="modelValue?.id === file.id
              ? 'border-[rgba(251,191,36,0.8)] bg-[rgba(201,164,90,0.14)]'
              : 'border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.62)] hover:border-[rgba(201,164,90,0.48)] hover:bg-[rgba(201,164,90,0.10)]'"
          >
            <!-- Multi-select checkbox -- Manager only, see `selectedIds`
                 prop comment. A sibling of the activation button below,
                 not nested inside it, so toggling it never also selects/
                 previews the file. -->
            <label
              v-if="mode === 'manager'"
              class="absolute left-1.5 top-1.5 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-none border border-white/40 bg-black/70"
              @click.stop
            >
              <input
                type="checkbox"
                class="h-3.5 w-3.5"
                :checked="selectedIds.has(file.id)"
                :aria-label="`Select ${file.title || file.filename || file.id}`"
                @click.stop
                @change="emit('toggle-select', file)"
              >
            </label>

            <button
              type="button"
              class="block w-full text-left"
              @click="selectFile(file)"
              @dblclick="emit('activate', file)"
            >
              <div v-if="browser.failedThumbnails.value.has(file.id)" class="flex aspect-square w-full flex-col items-center justify-center gap-2 bg-black/30 px-3 text-center">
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
                class="aspect-square w-full object-cover transition duration-200 group-hover:scale-[1.02]"
                @error="browser.onThumbnailError(file)"
              >

              <div class="border-t border-[rgba(201,164,90,0.18)] p-2">
                <div class="truncate text-xs font-semibold text-[#fff7df]">
                  {{ file.title || file.filename || file.id }}
                </div>
              </div>
            </button>
          </div>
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

        <div v-else-if="browser.limitReached.value" class="mt-4 rounded-none border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-center text-xs text-amber-200">
          This folder has more results than can be paged through here. Narrow your search or browse a specific folder to see more.
        </div>
      </main>

      <!-- Selected-file details/actions (right, desktop) -->
      <aside class="hidden min-h-0 overflow-y-auto border-l border-[rgba(201,164,90,0.22)] bg-black/20 p-5 lg:block">
        <template v-if="modelValue">
          <div class="eldra-image-frame relative aspect-square overflow-hidden rounded-none border bg-black/20">
            <div
              v-if="browser.failedThumbnails.value.has(modelValue.id)"
              class="flex h-full flex-col items-center justify-center gap-2 px-3 text-center"
            >
              <span class="text-[11px] uppercase tracking-wide text-[#9f9278]">Preview unavailable</span>
              <button
                type="button"
                class="eldra-button rounded-none px-2 py-1 text-[11px]"
                @click="browser.retryThumbnail(modelValue)"
              >
                Retry
              </button>
            </div>
            <template v-else>
              <div
                v-if="previewLoadedId !== modelValue.id"
                class="absolute inset-0 flex items-center justify-center text-xs text-[#9f9278]"
              >
                Loading preview...
              </div>
              <img
                :key="modelValue.id"
                :src="browser.thumbnailUrl(modelValue)"
                :alt="modelValue.title || modelValue.filename"
                class="h-full w-full object-contain transition-opacity duration-150"
                :class="previewLoadedId === modelValue.id ? 'opacity-100' : 'opacity-0'"
                @load="onPreviewLoad(modelValue)"
                @error="browser.onThumbnailError(modelValue)"
              >
            </template>
          </div>

          <div class="mt-4">
            <div class="truncate text-lg font-semibold text-[#fff7df]">
              {{ modelValue.title || modelValue.filename }}
            </div>
            <div class="mt-1 truncate text-xs text-[#9f9278]">{{ modelValue.filename }}</div>
          </div>

          <div class="mt-4 flex flex-wrap gap-2 text-[11px] text-[#9f9278]">
            <span class="eldra-gold-chip rounded-none border px-2 py-1">{{ modelValue.type || 'image' }}</span>
            <span class="rounded-none border border-[rgba(201,164,90,0.18)] px-2 py-1">{{ browser.formatBytes(modelValue.filesize) }}</span>
            <span v-if="modelValue.width || modelValue.height" class="rounded-none border border-[rgba(201,164,90,0.18)] px-2 py-1">
              {{ modelValue.width || '?' }} &times; {{ modelValue.height || '?' }}
            </span>
            <span v-if="browser.formatDate(modelValue.uploadedOn)" class="rounded-none border border-[rgba(201,164,90,0.18)] px-2 py-1">
              {{ browser.formatDate(modelValue.uploadedOn) }}
            </span>
          </div>

          <div class="mt-4">
            <slot name="details-actions" :file="modelValue" />
          </div>
        </template>

        <template v-else>
          <div class="eldra-codex-soft rounded-none border border-[rgba(201,164,90,0.18)] p-5 text-sm leading-7 text-[#9f9278]">
            <slot name="empty-details">
              Select an image to see its details.
            </slot>
          </div>
        </template>
      </aside>
    </div>

    <!-- Mobile folder drawer -->
    <Teleport to="body">
      <Transition
        enter-from-class="opacity-0"
        enter-active-class="transition duration-150"
        leave-to-class="opacity-0"
        leave-active-class="transition duration-150"
      >
        <div
          v-if="mobileFoldersOpen"
          class="fixed inset-0 z-[10000] flex lg:hidden"
          @click.self="mobileFoldersOpen = false"
        >
          <div class="absolute inset-0 bg-black/70" />
          <div class="relative ml-auto flex h-full w-[80vw] max-w-xs flex-col overflow-y-auto border-l border-[rgba(201,164,90,0.22)] bg-[linear-gradient(to_bottom,rgba(16,14,10,0.98),rgba(7,6,4,0.98))] p-4">
            <div class="mb-3 flex items-center justify-between">
              <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Folders</div>
              <button type="button" class="text-sm text-[#d8ceb8]" @click="mobileFoldersOpen = false">Close</button>
            </div>
            <ul class="space-y-1 text-sm">
              <li>
                <button
                  type="button"
                  class="w-full rounded-none px-2 py-1.5 text-left transition"
                  :class="browser.folderScope.value === 'all' ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
                  @click="goToVirtualScope('all')"
                >
                  All Media
                </button>
              </li>
              <li>
                <button
                  type="button"
                  class="w-full rounded-none px-2 py-1.5 text-left transition"
                  :class="browser.folderScope.value === 'unfiled' ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
                  @click="goToVirtualScope('unfiled')"
                >
                  Unfiled
                </button>
              </li>
            </ul>
            <div class="mt-4 text-[10px] uppercase tracking-[0.3em] text-[#6b6450]">Folders</div>
            <ul class="mt-2 space-y-1 text-sm">
              <MediaFolderTreeItem
                v-for="folder in rootFolders"
                :key="folder.id"
                :folder="folder"
                :depth="0"
                :children-by-parent="childrenByParent"
                :scope="browser.folderScope.value"
                :expanded="expandedFolders"
                @select="goToFolder"
                @toggle="toggleFolder"
              />
            </ul>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Mobile details drawer -->
    <Teleport to="body">
      <Transition
        enter-from-class="opacity-0"
        enter-active-class="transition duration-150"
        leave-to-class="opacity-0"
        leave-active-class="transition duration-150"
      >
        <div
          v-if="mobileDetailsOpen && modelValue"
          class="fixed inset-0 z-[10000] flex lg:hidden"
          @click.self="mobileDetailsOpen = false"
        >
          <div class="absolute inset-0 bg-black/70" />
          <div class="relative mt-auto flex max-h-[85vh] w-full flex-col overflow-y-auto border-t border-[rgba(201,164,90,0.22)] bg-[linear-gradient(to_bottom,rgba(16,14,10,0.98),rgba(7,6,4,0.98))] p-4">
            <div class="mb-3 flex items-center justify-between">
              <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Details</div>
              <button type="button" class="text-sm text-[#d8ceb8]" @click="mobileDetailsOpen = false">Close</button>
            </div>

            <div class="eldra-image-frame relative aspect-square overflow-hidden rounded-none border bg-black/20">
              <img
                :key="modelValue.id"
                :src="browser.thumbnailUrl(modelValue)"
                :alt="modelValue.title || modelValue.filename"
                class="h-full w-full object-contain"
              >
            </div>

            <div class="mt-4">
              <div class="truncate text-lg font-semibold text-[#fff7df]">{{ modelValue.title || modelValue.filename }}</div>
              <div class="mt-1 truncate text-xs text-[#9f9278]">{{ modelValue.filename }}</div>
            </div>

            <div class="mt-4">
              <slot name="details-actions" :file="modelValue" />
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
