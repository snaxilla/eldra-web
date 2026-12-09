<script setup lang="ts">
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'
import MediaBrowserPanel from '~/components/world/media/MediaBrowserPanel.vue'
import { useMediaBrowser } from '~/composables/useMediaBrowser'
import type { MediaFile } from '~/composables/useMediaBrowser'
import { useMediaDeleteDialog } from '~/composables/useMediaDeleteDialog'
import { useMediaBulkDeleteDialog } from '~/composables/useMediaBulkDeleteDialog'

definePageMeta({
  layout: 'world-workspace'
})

type UsagePlace = {
  surface: string
  label: string
  protected: boolean
  kind: 'current' | 'history'
}

// Production acceptance repair -- usage is no longer scanned for every
// LISTED file (the old per-card batch scan); it is shown ONLY for the
// currently SELECTED file, in the details panel, matching the redesigned
// "detailed usage ... in the selected-file details panel rather than
// repeating every control on every thumbnail" layout. 'error' is distinct
// from 'unknown' for the same reason useMediaDeleteDialog.ts now
// distinguishes them: 'unknown' means the SERVER completed a scan and
// reported it was incomplete (names which surface in `failedSurfaces`);
// 'error' means the HTTP request itself never completed (network, auth,
// a 500) -- collapsing the two was the actual cause of an undiagnosable
// "usage could not be fully verified" message reaching the owner.
//
// Owner acceptance follow-up -- this check used to fire AUTOMATICALLY on
// every selection change, which meant simply clicking through or
// arrow-keying across the grid silently triggered one full
// loadWorldUsageContext scan (8-10 Directus queries) per file landed on --
// exactly the "cheap browsing" regression the task called out, and the
// same admission pool Delete/Retry share, so a few seconds of arrow-key
// browsing could exhaust it for everyone. 'idle' is the new resting state
// a fresh selection starts in -- nothing is fetched until the owner
// explicitly clicks "Check usage" (or Retry) in the details panel.
// Deletion safety is unaffected either way: openFor() in
// useMediaDeleteDialog.ts always runs its OWN fresh check when the delete
// dialog opens, regardless of whether this on-demand check ever ran.
type SelectedFileUsageStatus = 'idle' | 'checking' | 'busy' | 'error' | 'in-use' | 'unknown' | 'history-only' | 'none'

type SelectedFileUsage = {
  status: SelectedFileUsageStatus
  places: UsagePlace[]
  failedSurfaces: string[]
}

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))

// Unified Gallery Pass 2, Section A -- shared listing/search/folder-nav/
// upload/thumbnail state lives in useMediaBrowser, reused by this Gallery
// AND WorldMediaPicker.vue. The actual browsing LAYOUT is now also
// shared, via MediaBrowserPanel.vue (production acceptance repair) --
// what stays here, deliberately: usage-on-selection, folder
// create/rename dialogs, and the delete confirmation flow below.
const browser = useMediaBrowser(worldId)

// Mirrors the original `await useFetch(...)` top-level await -- runs
// during SSR too (Nuxt's $fetch is universal), so the Gallery still
// server-renders its first page instead of flashing a client-only
// loading state on first visit.
await Promise.all([browser.loadFolders(), browser.refresh()])

const deleteError = ref('')
const deleteSuccess = ref('')
const selectedFile = ref<MediaFile | null>(null)
const lightboxOpen = ref(false)

// Media Manager views + background toggle (last pass) -- Manager-only
// view/thumbnail-size preferences, persisted via this repo's established
// browser-preference pattern (see AppSidebar.vue's `eldra-sidebar-collapsed`:
// useState + an import.meta.client-guarded onMounted read + a watch-to-write).
// Deliberately NOT part of useMediaBrowser's own state -- that composable's
// watchers only react to worldId/folderScope/search (loadFolders/refresh),
// so neither preference can ever retrigger a file fetch or a usage scan;
// they're pure presentation props passed straight through to
// MediaBrowserPanel, which the Picker never sets, so it is unaffected.
const viewMode = useState<'grid' | 'list'>('eldra-media-manager-view-mode', () => 'grid')
const thumbnailSize = useState<'compact' | 'comfortable'>('eldra-media-manager-thumbnail-size', () => 'comfortable')

if (import.meta.client) {
  onMounted(() => {
    const savedView = localStorage.getItem('eldra-media-manager-view-mode')
    if (savedView === 'grid' || savedView === 'list') viewMode.value = savedView

    const savedSize = localStorage.getItem('eldra-media-manager-thumbnail-size')
    if (savedSize === 'compact' || savedSize === 'comfortable') thumbnailSize.value = savedSize
  })

  watch(viewMode, (value) => {
    localStorage.setItem('eldra-media-manager-view-mode', value)
  })

  watch(thumbnailSize, (value) => {
    localStorage.setItem('eldra-media-manager-thumbnail-size', value)
  })
}

watch(worldId, () => {
  selectedFile.value = null
  lightboxOpen.value = false
})

// ---------------------------------------------------------------------
// Multi-select + Move selected (Manager only -- MediaBrowserPanel never
// renders a checkbox in picker mode, see its own `selectedIds` prop
// comment). Selection survives a Grid/List or thumbnail-size switch
// (neither is wired to any of the watchers below), and clears on exactly
// the same three dependencies useMediaBrowser.ts's own fetch-triggering
// watchers react to (World, folderScope, search) -- watched directly
// here rather than inside that shared composable, since selection is a
// Manager-only concept the Picker must never gain by accident.
// ---------------------------------------------------------------------
// Gallery Final Pass -- the same 20-file cap now gates BOTH Move Selected
// and Delete Selected (the latter's server-side delete-batch.post.ts
// enforces this exact number independently; this is just the client-side
// mirror so the button disables before a doomed request is even sent).
const MAX_BULK_SELECTED = 20

const multiSelectedIds = ref<Set<string>>(new Set())
const selectedCount = computed(() => multiSelectedIds.value.size)
const bulkSelectionExceedsCap = computed(() => selectedCount.value > MAX_BULK_SELECTED)

function onToggleSelect(file: MediaFile) {
  const next = new Set(multiSelectedIds.value)
  if (next.has(file.id)) next.delete(file.id)
  else next.add(file.id)
  multiSelectedIds.value = next
}

function clearSelection() {
  multiSelectedIds.value = new Set()
}

watch(worldId, clearSelection)
watch(() => browser.folderScope.value, clearSelection)
watch(() => browser.search.value, clearSelection)

const moveSelectedOpen = ref(false)
const moveSelectedTargetFolder = ref<string>('unfiled')
const movingSelected = ref(false)
const moveSelectedError = ref('')

function openMoveSelectedDialog() {
  if (bulkSelectionExceedsCap.value) return
  moveSelectedTargetFolder.value = currentFolder.value ? currentFolder.value.id : 'unfiled'
  moveSelectedError.value = ''
  moveSelectedOpen.value = true
}

// Sequential, not concurrent -- reuses the existing single-file move
// endpoint exactly as-is (no new bulk endpoint). Each successful move
// already updates `browser.files` in place via moveFile's own existing
// behavior (no full refresh, no usage scan -- see useMediaBrowser.ts's
// own comment on that function). On partial failure, only the FAILED
// ids remain selected afterward, so a retry can't re-move an id that
// already succeeded.
async function submitMoveSelected() {
  if (movingSelected.value) return

  const ids = Array.from(multiSelectedIds.value)
  if (!ids.length) return

  movingSelected.value = true
  moveSelectedError.value = ''

  const targetFolderId = moveSelectedTargetFolder.value === 'unfiled' ? null : moveSelectedTargetFolder.value
  const failedIds = new Set<string>()
  let succeeded = 0

  for (const id of ids) {
    try {
      await browser.moveFile(id, targetFolderId)
      succeeded += 1
    } catch {
      failedIds.add(id)
    }
  }

  multiSelectedIds.value = failedIds
  movingSelected.value = false

  if (failedIds.size > 0) {
    moveSelectedError.value = `${succeeded} of ${ids.length} moved. ${failedIds.size} failed and remain selected -- try again.`
    return
  }

  moveSelectedOpen.value = false
  deleteSuccess.value = `Moved ${succeeded} image${succeeded === 1 ? '' : 's'}.`
}

// ---------------------------------------------------------------------
// Delete Selected (Gallery Final Pass) -- styled bulk confirmation,
// mirroring the single-delete dialog's own usage-check/acknowledgement
// pattern but for the whole selection at once. The stale-check guards and
// the server-authoritative fresh scan at submit time live in
// useMediaBulkDeleteDialog.ts itself, same extraction reasoning as
// useMediaDeleteDialog.ts.
// ---------------------------------------------------------------------
const bulkDeleteDialog = useMediaBulkDeleteDialog<MediaFile>(worldId, {
  onDeleted: (deletedFiles) => {
    if (!deletedFiles.length) return

    const deletedIds = new Set(deletedFiles.map((file) => file.id))

    // In place, never a full refresh -- "Remove successes in place and
    // keep blocked or failed files selected" is an explicit requirement,
    // not just a nicety carried over from moveFile's own reasoning.
    browser.files.value = browser.files.value.filter((file) => !deletedIds.has(file.id))

    const nextSelected = new Set(multiSelectedIds.value)
    for (const id of deletedIds) nextSelected.delete(id)
    multiSelectedIds.value = nextSelected

    if (selectedFile.value && deletedIds.has(selectedFile.value.id)) {
      selectedFile.value = null
      lightboxOpen.value = false
    }

    deleteSuccess.value = `Deleted ${deletedFiles.length} image${deletedFiles.length === 1 ? '' : 's'}.`
  }
})

function openDeleteSelectedDialog() {
  if (bulkSelectionExceedsCap.value || !selectedCount.value) return
  const ids = new Set(multiSelectedIds.value)
  const targets = browser.files.value.filter((file) => ids.has(file.id))
  bulkDeleteDialog.openFor(targets)
}

function onActivate() {
  lightboxOpen.value = true
}

function closeLightbox() {
  lightboxOpen.value = false
}

// ---------------------------------------------------------------------
// Selected-file usage -- resolved only on an EXPLICIT "Check usage"/Retry
// click, never automatically on selection (see the type comment above).
// Never for every listed file either way -- this replaces the old
// whole-page batch scan, it does not bring it back.
// ---------------------------------------------------------------------
const selectedFileUsage = ref<SelectedFileUsage>({ status: 'idle', places: [], failedSurfaces: [] })

async function loadSelectedFileUsage(file: MediaFile) {
  selectedFileUsage.value = { status: 'checking', places: [], failedSurfaces: [] }

  try {
    const res: any = await $fetch(`/api/worlds/${worldId.value}/media/${file.id}/usage`)
    if (selectedFile.value?.id !== file.id) return
    selectedFileUsage.value = {
      status: res?.usage?.status || 'unknown',
      places: Array.isArray(res?.usage?.places) ? res.usage.places : [],
      failedSurfaces: Array.isArray(res?.usage?.diagnostics?.failedSurfaces) ? res.usage.diagnostics.failedSurfaces : []
    }
  } catch (err: any) {
    if (selectedFile.value?.id !== file.id) return
    const busy = Number(err?.statusCode ?? err?.response?.status) === 503
    selectedFileUsage.value = { status: busy ? 'busy' : 'error', places: [], failedSurfaces: [] }
  }
}

// A new selection always resets back to 'idle' -- it must never silently
// keep showing the PREVIOUS file's usage result, but it also must never
// auto-fire a new scan just because the selection changed (that was the
// actual "arrowing through the grid starts a scan per file" regression).
watch(selectedFile, () => {
  selectedFileUsage.value = { status: 'idle', places: [], failedSurfaces: [] }
})

function checkSelectedFileUsage() {
  if (selectedFile.value) loadSelectedFileUsage(selectedFile.value)
}

function usageStatusLabel(status: SelectedFileUsageStatus) {
  if (status === 'idle') return 'Usage not checked'
  if (status === 'checking') return 'Checking usage...'
  if (status === 'busy') return 'Usage check busy'
  if (status === 'error') return 'Usage check failed'
  if (status === 'in-use') return 'In use'
  if (status === 'unknown') return 'Usage unknown'
  if (status === 'history-only') return 'History only'
  return 'No references found'
}

function usageStatusClass(status: SelectedFileUsageStatus) {
  if (status === 'idle' || status === 'checking') return 'border-[rgba(201,164,90,0.25)] bg-black/20 text-[#9f9278]'
  if (status === 'busy' || status === 'error') return 'border-amber-500/25 bg-amber-500/10 text-amber-200'
  if (status === 'in-use') return 'border-amber-500/30 bg-amber-500/10 text-amber-200'
  if (status === 'unknown') return 'border-red-500/25 bg-red-500/10 text-red-200'
  if (status === 'history-only') return 'border-sky-500/25 bg-sky-500/10 text-sky-200'
  return 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
}

async function copyUrl(file: MediaFile) {
  try {
    await navigator.clipboard.writeText(file.url)
    deleteSuccess.value = 'Asset URL copied.'
    window.setTimeout(() => {
      if (deleteSuccess.value === 'Asset URL copied.') deleteSuccess.value = ''
    }, 2000)
  } catch {
    deleteError.value = 'Could not copy URL.'
  }
}

async function onMoveFileChange(file: MediaFile, event: Event) {
  const select = event.target as HTMLSelectElement
  const value = select.value
  const folderId = value === 'unfiled' ? null : value

  deleteError.value = ''

  try {
    await browser.moveFile(file.id, folderId)
  } catch (error: any) {
    deleteError.value =
      error?.data?.statusMessage || error?.data?.message || error?.message || 'Could not move image.'
  }
}

// ---------------------------------------------------------------------
// Folder tree (flat, depth-annotated) -- still needed here for the Move
// dropdown's own `<option>` list (indented by depth); the LEFT-side
// navigation tree itself is now owned by MediaBrowserPanel.vue.
// ---------------------------------------------------------------------
type FolderTreeRow = { id: string; name: string; depth: number }

const folderTree = computed<FolderTreeRow[]>(() => {
  const byParent = new Map<string | null, { id: string; name: string; parentFolderId: string | null }[]>()
  for (const folder of browser.folders.value) {
    const key = folder.parentFolderId
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key)!.push(folder)
  }

  const rows: FolderTreeRow[] = []
  function walk(parentId: string | null, depth: number) {
    const children = (byParent.get(parentId) || []).slice().sort((a, b) => a.name.localeCompare(b.name))
    for (const child of children) {
      rows.push({ id: child.id, name: child.name, depth })
      walk(child.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
})

const currentFolder = computed(() => {
  const scope = browser.folderScope.value
  if (scope === 'all' || scope === 'unfiled') return null
  return browser.folders.value.find((folder) => folder.id === scope) || null
})

const newFolderOpen = ref(false)
const newFolderName = ref('')
const newFolderError = ref('')
const creatingFolder = ref(false)

function openNewFolderDialog() {
  newFolderName.value = ''
  newFolderError.value = ''
  newFolderOpen.value = true
}

async function submitNewFolder() {
  const name = newFolderName.value.trim()
  if (!name || creatingFolder.value) return

  creatingFolder.value = true
  newFolderError.value = ''

  try {
    const parentId = currentFolder.value ? currentFolder.value.id : null
    const folder = await browser.createFolder(name, parentId)
    newFolderOpen.value = false
    if (folder?.id) browser.folderScope.value = folder.id
  } catch (error: any) {
    newFolderError.value =
      error?.data?.statusMessage || error?.data?.message || error?.message || 'Could not create folder.'
  } finally {
    creatingFolder.value = false
  }
}

const renameFolderOpen = ref(false)
const renameFolderName = ref('')
const renameFolderError = ref('')
const renamingFolder = ref(false)

function openRenameFolderDialog() {
  if (!currentFolder.value) return
  renameFolderName.value = currentFolder.value.name
  renameFolderError.value = ''
  renameFolderOpen.value = true
}

async function submitRenameFolder() {
  const name = renameFolderName.value.trim()
  if (!currentFolder.value || !name || renamingFolder.value) return

  renamingFolder.value = true
  renameFolderError.value = ''

  try {
    await browser.renameFolder(currentFolder.value.id, name)
    renameFolderOpen.value = false
  } catch (error: any) {
    renameFolderError.value =
      error?.data?.statusMessage || error?.data?.message || error?.message || 'Could not rename folder.'
  } finally {
    renamingFolder.value = false
  }
}

// ---------------------------------------------------------------------
// Manage folder: Move + Delete (Gallery Final Pass). Rename already
// existed above; these two round out the "Rename, Move, and Delete" menu
// for whichever real folder is currently selected (All Media/Unfiled
// stay browsing-only -- `currentFolder` is already null for both, so
// every one of these guards against it being null already excludes
// them).
// ---------------------------------------------------------------------
const moveFolderOpen = ref(false)
const moveFolderTarget = ref<string>('top')
const movingFolder = ref(false)
const moveFolderError = ref('')

// Destinations offered in the UI deliberately exclude the folder itself
// and anything inside its own subtree -- the server (moveFolder in
// media-folders.ts) rejects both independently either way, this is only
// so the picker doesn't even offer a choice guaranteed to come back as
// an error.
const moveFolderDestinationOptions = computed<FolderTreeRow[]>(() => {
  if (!currentFolder.value) return folderTree.value

  const excluded = new Set<string>([currentFolder.value.id])
  let growing = true
  while (growing) {
    growing = false
    for (const folder of browser.folders.value) {
      if (folder.parentFolderId && excluded.has(folder.parentFolderId) && !excluded.has(folder.id)) {
        excluded.add(folder.id)
        growing = true
      }
    }
  }

  return folderTree.value.filter((row) => !excluded.has(row.id))
})

function openMoveFolderDialog() {
  if (!currentFolder.value) return
  moveFolderTarget.value = currentFolder.value.parentFolderId || 'top'
  moveFolderError.value = ''
  moveFolderOpen.value = true
}

async function submitMoveFolder() {
  if (!currentFolder.value || movingFolder.value) return

  movingFolder.value = true
  moveFolderError.value = ''

  try {
    const destination = moveFolderTarget.value === 'top' ? null : moveFolderTarget.value
    await browser.moveFolder(currentFolder.value.id, destination)
    moveFolderOpen.value = false
    deleteSuccess.value = 'Folder moved.'
  } catch (error: any) {
    moveFolderError.value =
      error?.data?.statusMessage || error?.data?.message || error?.message || 'Could not move folder.'
  } finally {
    movingFolder.value = false
  }
}

// GALLERY -- safe folder Delete (Part B). Empty-folder only; the server
// (media-folders.ts's own deleteFolder, backed by a DB-level restrictive
// FK once scripts/directus/add-media-folders-restrict-fk.mjs has been
// run) blocks a nonempty folder with a clear 409 regardless of what this
// dialog's own state believes -- this is a styled confirmation, not a
// second source of truth about emptiness.
const deleteFolderOpen = ref(false)
const deletingFolder = ref(false)
const deleteFolderError = ref('')

function openDeleteFolderDialog() {
  if (!currentFolder.value) return
  deleteFolderError.value = ''
  deleteFolderOpen.value = true
}

async function submitDeleteFolder() {
  if (!currentFolder.value || deletingFolder.value) return

  const folder = currentFolder.value
  deletingFolder.value = true
  deleteFolderError.value = ''

  try {
    await browser.deleteFolder(folder.id)
    deleteFolderOpen.value = false
    deleteSuccess.value = `Folder "${folder.name}" deleted.`
    // Return to the former parent, or All Media if it was top-level.
    browser.folderScope.value = folder.parentFolderId || 'all'
  } catch (error: any) {
    deleteFolderError.value =
      error?.data?.statusMessage || error?.data?.message || error?.message || 'Could not delete folder.'
  } finally {
    deletingFolder.value = false
  }
}

const manageFolderMenuItems = computed(() => [[
  {
    label: 'Rename',
    icon: 'i-lucide-pencil',
    onSelect: openRenameFolderDialog
  },
  {
    label: 'Move',
    icon: 'i-lucide-folder-symlink',
    onSelect: openMoveFolderDialog
  }
], [
  {
    label: 'Delete',
    icon: 'i-lucide-trash-2',
    onSelect: openDeleteFolderDialog
  }
]])

// ---------------------------------------------------------------------
// Styled single-delete confirmation (Section E) -- replaces
// window.confirm. A FRESH usage check is fetched when the dialog opens
// (never trusting selectedFileUsage, which could be stale, or simply
// never resolved past 'checking'/'unknown'/'error'). The server performs
// its OWN fresh check again at the moment of deletion (index.delete.ts)
// -- this dialog's check is for display and to gate the Delete button
// client-side; it is not a substitute for that server-side guarantee.
// The stale-check/stale-World guards live in useMediaDeleteDialog.ts
// itself, extracted there so they are directly unit-testable.
// ---------------------------------------------------------------------
const deleteDialog = useMediaDeleteDialog<MediaFile>(worldId, {
  onDeleted: (file) => {
    if (selectedFile.value?.id === file.id) selectedFile.value = null
    deleteSuccess.value = 'Image deleted.'
    return browser.refresh()
  }
})
</script>

<template>
  <!-- `display: contents` -- see backgrounds.vue's own identical comment. -->
  <div class="contents">
  <div class="flex h-full flex-col overflow-hidden bg-transparent">
    <div class="mx-auto w-full max-w-[1600px] px-6 pt-6">
      <div v-if="browser.uploadError.value" class="mb-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
        {{ browser.uploadError.value }}
      </div>

      <div v-if="deleteError" class="mb-3 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
        {{ deleteError }}
      </div>

      <div v-if="deleteSuccess" class="mb-3 rounded-none border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
        {{ deleteSuccess }}
      </div>
    </div>

    <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes mx-6 mb-6 flex min-h-0 flex-1 flex-col rounded-none border backdrop-blur-xl">
      <MediaBrowserPanel
        v-model="selectedFile"
        :browser="browser"
        mode="manager"
        title="Media Gallery"
        description="Upload, organize, preview, copy, and delete Directus images used by this world."
        :view-mode="viewMode"
        :thumbnail-size="thumbnailSize"
        :selected-ids="multiSelectedIds"
        @activate="onActivate"
        @toggle-select="onToggleSelect"
      >
        <template #toolbar-extra>
          <div
            v-if="selectedCount > 0"
            class="flex items-center gap-2 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs text-[#d8ceb8]"
          >
            <span>{{ selectedCount }} selected</span>
            <button type="button" class="underline-offset-2 hover:underline" @click="clearSelection">
              Clear selection
            </button>
            <button
              type="button"
              class="eldra-button rounded-none px-3 py-1.5 text-xs disabled:opacity-50"
              :disabled="bulkSelectionExceedsCap"
              :title="bulkSelectionExceedsCap ? `Select ${MAX_BULK_SELECTED} or fewer files to move at once.` : ''"
              @click="openMoveSelectedDialog"
            >
              Move selected
            </button>
            <button
              type="button"
              class="rounded-none border border-red-500/25 bg-red-500/10 px-3 py-1.5 text-xs text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
              :disabled="bulkSelectionExceedsCap"
              :title="bulkSelectionExceedsCap ? `Select ${MAX_BULK_SELECTED} or fewer files to delete at once.` : ''"
              @click="openDeleteSelectedDialog"
            >
              Delete selected
            </button>
          </div>

          <div
            class="flex items-center gap-0.5 rounded-none border border-[rgba(201,164,90,0.24)]"
            role="group"
            aria-label="View"
          >
            <button
              type="button"
              class="px-3 py-2 text-xs transition"
              :class="viewMode === 'grid' ? 'bg-[rgba(201,164,90,0.18)] text-white' : 'text-[#9f9278] hover:text-white'"
              :aria-pressed="viewMode === 'grid'"
              aria-label="Grid view"
              title="Grid view"
              @click="viewMode = 'grid'"
            >
              <UIcon name="i-lucide-grid-3x3" class="h-4 w-4" />
            </button>
            <button
              type="button"
              class="px-3 py-2 text-xs transition"
              :class="viewMode === 'list' ? 'bg-[rgba(201,164,90,0.18)] text-white' : 'text-[#9f9278] hover:text-white'"
              :aria-pressed="viewMode === 'list'"
              aria-label="List view"
              title="List view"
              @click="viewMode = 'list'"
            >
              <UIcon name="i-lucide-list" class="h-4 w-4" />
            </button>
          </div>

          <div
            class="flex items-center gap-0.5 rounded-none border border-[rgba(201,164,90,0.24)]"
            role="group"
            aria-label="Thumbnail size"
          >
            <button
              type="button"
              class="px-3 py-2 text-xs transition"
              :class="thumbnailSize === 'compact' ? 'bg-[rgba(201,164,90,0.18)] text-white' : 'text-[#9f9278] hover:text-white'"
              :aria-pressed="thumbnailSize === 'compact'"
              aria-label="Compact thumbnails"
              title="Compact thumbnails"
              @click="thumbnailSize = 'compact'"
            >
              Compact
            </button>
            <button
              type="button"
              class="px-3 py-2 text-xs transition"
              :class="thumbnailSize === 'comfortable' ? 'bg-[rgba(201,164,90,0.18)] text-white' : 'text-[#9f9278] hover:text-white'"
              :aria-pressed="thumbnailSize === 'comfortable'"
              aria-label="Comfortable thumbnails"
              title="Comfortable thumbnails"
              @click="thumbnailSize = 'comfortable'"
            >
              Comfortable
            </button>
          </div>

          <button
            type="button"
            class="rounded-none border border-[rgba(201,164,90,0.24)] px-4 py-2 text-sm text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)] hover:text-white"
            @click="openNewFolderDialog"
          >
            New Folder
          </button>

          <UDropdownMenu
            v-if="currentFolder"
            :items="manageFolderMenuItems"
            :content="{ align: 'start', side: 'bottom' }"
          >
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-none border border-[rgba(201,164,90,0.24)] px-4 py-2 text-sm text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)] hover:text-white"
            >
              Manage folder
              <UIcon name="i-lucide-chevron-down" class="h-3.5 w-3.5" />
            </button>
          </UDropdownMenu>
        </template>

        <template #details-actions="{ file }">
          <div class="grid gap-3">
            <div>
              <span class="rounded-none border px-2 py-1 text-[11px]" :class="usageStatusClass(selectedFileUsage.status)">
                {{ usageStatusLabel(selectedFileUsage.status) }}
              </span>
            </div>

            <div class="rounded-none border border-[rgba(201,164,90,0.14)] bg-black/20 p-2 text-[11px] text-[#9f9278]">
              <ul v-if="selectedFileUsage.places.length" class="space-y-1">
                <li v-for="(place, index) in selectedFileUsage.places" :key="index">{{ place.label }}</li>
              </ul>

              <p v-else-if="selectedFileUsage.status === 'idle'">
                Usage has not been checked for this image yet -- browsing/selecting never runs a scan on
                its own.
                <button type="button" class="ml-1 underline" @click="checkSelectedFileUsage">Check usage</button>
              </p>

              <p v-else-if="selectedFileUsage.status === 'checking'">Checking usage...</p>

              <p v-else-if="selectedFileUsage.status === 'busy'">
                Too many usage checks are running right now.
                <button type="button" class="ml-1 underline" @click="checkSelectedFileUsage">Retry</button>
              </p>

              <p v-else-if="selectedFileUsage.status === 'error'">
                Could not check this image's usage -- the request failed.
                <button type="button" class="ml-1 underline" @click="checkSelectedFileUsage">Retry</button>
              </p>

              <p v-else-if="selectedFileUsage.status === 'unknown'">
                Could not fully verify this image's usage{{ selectedFileUsage.failedSurfaces.length ? ` (unable to check: ${selectedFileUsage.failedSurfaces.join(', ')})` : '' }}.
                <button type="button" class="ml-1 underline" @click="checkSelectedFileUsage">Retry</button>
              </p>

              <p v-else-if="selectedFileUsage.status === 'none'">
                No references found among this World's maps, pins, entities, article text, timelines, or
                settings. This does not guarantee the image is safe to delete -- images pasted into article
                text as an external link, copies saved outside the app, or set as a character sheet's own
                display theme (stored in each player's browser, not checkable from here) can't be verified.
              </p>
            </div>

            <label class="block text-[11px] text-[#9f9278]">
              Folder
              <select
                class="eldra-input mt-1 w-full rounded-none px-2 py-1.5 text-xs"
                :value="file.folderId || 'unfiled'"
                @change="onMoveFileChange(file, $event)"
              >
                <option value="unfiled">Unfiled</option>
                <option v-for="row in folderTree" :key="row.id" :value="row.id">
                  {{ '—'.repeat(row.depth) }} {{ row.name }}
                </option>
              </select>
            </label>

            <div class="flex gap-2">
              <button
                type="button"
                class="eldra-button flex-1 rounded-none px-3 py-2 text-xs"
                @click="copyUrl(file)"
              >
                Copy URL
              </button>

              <button
                type="button"
                class="rounded-none border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-200 transition hover:bg-red-500/20"
                @click="deleteDialog.openFor(file)"
              >
                Delete
              </button>
            </div>
          </div>
        </template>
      </MediaBrowserPanel>
    </section>

    <Teleport to="body">
      <Transition
        enter-from-class="opacity-0"
        enter-active-class="transition duration-150"
        leave-to-class="opacity-0"
        leave-active-class="transition duration-150"
      >
        <div
          v-if="lightboxOpen && selectedFile"
          class="fixed inset-0 z-[9999] flex items-center justify-center bg-[#050505]/90 p-4 backdrop-blur-sm"
          @click.self="closeLightbox"
        >
          <div class="relative max-h-[92vh] max-w-[92vw]">
            <button
              type="button"
              class="absolute right-3 top-3 z-10 rounded-none border border-white/15 bg-black/65 px-3 py-2 text-sm text-white backdrop-blur transition hover:bg-black/85"
              @click="closeLightbox"
            >
              Close
            </button>

            <img
              :src="selectedFile.url"
              :alt="selectedFile.title || selectedFile.filename"
              class="max-h-[78vh] max-w-[92vw] rounded-none border border-[rgba(201,164,90,0.28)] object-contain shadow-2xl"
            >

            <div class="mt-3 rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.88)] px-4 py-3 text-sm text-[#d8ceb8]">
              <div class="font-semibold text-[#fff7df]">{{ selectedFile.title || selectedFile.filename }}</div>
              <div class="mt-1 text-xs text-[#9f9278]">{{ selectedFile.id }}</div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- New Folder -->
    <UModal
      v-model:open="newFolderOpen"
      title="New Folder"
      :description="currentFolder ? `Create a folder inside “${currentFolder.name}”.` : 'Create a top-level folder.'"
    >
      <template #body>
        <div class="grid gap-3">
          <label class="block">
            <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-[#9f9278]">Folder name</span>
            <input
              v-model="newFolderName"
              type="text"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm"
              maxlength="80"
              @keydown.enter="submitNewFolder"
            >
          </label>

          <div v-if="newFolderError" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {{ newFolderError }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="newFolderOpen = false"
            >
              Cancel
            </button>
            <button
              type="button"
              class="eldra-button flex-1 rounded-none px-3 py-2 text-sm font-semibold disabled:opacity-50"
              :disabled="!newFolderName.trim() || creatingFolder"
              @click="submitNewFolder"
            >
              {{ creatingFolder ? 'Creating...' : 'Create' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Rename Folder -->
    <UModal
      v-model:open="renameFolderOpen"
      title="Rename Folder"
      description="This only changes the folder's name; files inside it are unaffected."
    >
      <template #body>
        <div class="grid gap-3">
          <label class="block">
            <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-[#9f9278]">Folder name</span>
            <input
              v-model="renameFolderName"
              type="text"
              class="eldra-input w-full rounded-none px-3 py-2 text-sm"
              maxlength="80"
              @keydown.enter="submitRenameFolder"
            >
          </label>

          <div v-if="renameFolderError" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {{ renameFolderError }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="renameFolderOpen = false"
            >
              Cancel
            </button>
            <button
              type="button"
              class="eldra-button flex-1 rounded-none px-3 py-2 text-sm font-semibold disabled:opacity-50"
              :disabled="!renameFolderName.trim() || renamingFolder"
              @click="submitRenameFolder"
            >
              {{ renamingFolder ? 'Renaming...' : 'Rename' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Move Folder -->
    <UModal
      v-model:open="moveFolderOpen"
      title="Move folder"
      :description="currentFolder ? `Move “${currentFolder.name}” to a new location. Its files and subfolders move with it.` : ''"
    >
      <template #body>
        <div class="grid gap-3">
          <label class="block">
            <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-[#9f9278]">Destination</span>
            <select v-model="moveFolderTarget" class="eldra-input w-full rounded-none px-3 py-2 text-sm">
              <option value="top">Top level</option>
              <option v-for="row in moveFolderDestinationOptions" :key="row.id" :value="row.id">
                {{ '—'.repeat(row.depth) }} {{ row.name }}
              </option>
            </select>
          </label>

          <div v-if="moveFolderError" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {{ moveFolderError }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="moveFolderOpen = false"
            >
              Cancel
            </button>
            <button
              type="button"
              class="eldra-button flex-1 rounded-none px-3 py-2 text-sm font-semibold disabled:opacity-50"
              :disabled="movingFolder"
              @click="submitMoveFolder"
            >
              {{ movingFolder ? 'Moving...' : 'Move' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Delete Folder -->
    <UModal
      v-model:open="deleteFolderOpen"
      title="Delete folder"
      :description="currentFolder ? `Permanently delete “${currentFolder.name}”? This only works if it is empty -- it will be blocked if it still contains files or subfolders.` : ''"
    >
      <template #body>
        <div class="grid gap-3">
          <div v-if="deleteFolderError" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {{ deleteFolderError }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="deleteFolderOpen = false"
            >
              Cancel
            </button>
            <button
              type="button"
              class="flex-1 rounded-none border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
              :disabled="deletingFolder"
              @click="submitDeleteFolder"
            >
              {{ deletingFolder ? 'Deleting...' : 'Delete folder' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Move Selected (multi-select) -->
    <UModal
      v-model:open="moveSelectedOpen"
      title="Move selected images"
      :description="`Move ${selectedCount} image${selectedCount === 1 ? '' : 's'} to a folder.`"
    >
      <template #body>
        <div class="grid gap-3">
          <label class="block">
            <span class="mb-2 block text-xs uppercase tracking-[0.22em] text-[#9f9278]">Destination folder</span>
            <select v-model="moveSelectedTargetFolder" class="eldra-input w-full rounded-none px-3 py-2 text-sm">
              <option value="unfiled">Unfiled</option>
              <option v-for="row in folderTree" :key="row.id" :value="row.id">
                {{ '—'.repeat(row.depth) }} {{ row.name }}
              </option>
            </select>
          </label>

          <div v-if="moveSelectedError" class="rounded-none border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {{ moveSelectedError }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="moveSelectedOpen = false"
            >
              Cancel
            </button>
            <button
              type="button"
              class="eldra-button flex-1 rounded-none px-3 py-2 text-sm font-semibold disabled:opacity-50"
              :disabled="movingSelected || !selectedCount"
              @click="submitMoveSelected"
            >
              {{ movingSelected ? 'Moving...' : 'Move' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Styled single-delete confirmation (Section E) -- replaces
         window.confirm. -->
    <UModal
      :open="deleteDialog.open.value"
      title="Delete image?"
      description="This permanently removes the file from Directus. It cannot be undone."
      @update:open="deleteDialog.onOpenChange"
    >
      <template #body>
        <div v-if="deleteDialog.target.value" class="grid gap-4">
          <div class="flex items-center gap-3">
            <img
              v-if="!browser.failedThumbnails.value.has(deleteDialog.target.value.id)"
              :src="browser.thumbnailUrl(deleteDialog.target.value)"
              :alt="deleteDialog.target.value.title || deleteDialog.target.value.filename"
              class="h-16 w-16 shrink-0 rounded-none border border-[rgba(201,164,90,0.24)] object-cover"
            >
            <div class="min-w-0">
              <div class="truncate text-sm font-semibold text-[#fff7df]">
                {{ deleteDialog.target.value.title || deleteDialog.target.value.filename || deleteDialog.target.value.id }}
              </div>
              <div class="truncate text-xs text-[#9f9278]">{{ deleteDialog.target.value.filename }}</div>
            </div>
          </div>

          <div v-if="deleteDialog.usageChecking.value" class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/20 px-3 py-2 text-xs text-[#9f9278]">
            Checking current usage...
          </div>

          <div v-else-if="deleteDialog.blockedReason.value" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            <p>{{ deleteDialog.blockedReason.value }}</p>
            <button
              v-if="deleteDialog.canRetry.value"
              type="button"
              class="mt-2 underline"
              @click="deleteDialog.retryCheck"
            >
              Retry check
            </button>
          </div>

          <template v-else-if="deleteDialog.requiresAcknowledgement.value">
            <div class="rounded-none border border-sky-500/20 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
              <p>
                This image has no CURRENT references -- it only appears in saved revision history
                <template v-if="deleteDialog.usagePlaces.value.length">({{ deleteDialog.usagePlaces.value.map((p) => p.label).join(', ') }})</template>.
              </p>
              <p class="mt-2">
                Revision history itself is never deleted or rewritten. If an old revision is ever restored
                afterward, it may show missing artwork where this image used to be -- the image itself will
                not be recoverable from that reference once deleted.
              </p>
            </div>
            <label class="flex items-start gap-2 text-xs text-[#d8ceb8]">
              <input v-model="deleteDialog.acknowledgeHistoryOnly.value" type="checkbox" class="mt-0.5">
              <span>I understand this image may still be referenced by saved revision history, and that deleting it is not reversible.</span>
            </label>
          </template>

          <div v-else class="rounded-none border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            No references found. This does not guarantee external/localStorage-only uses (e.g. a character sheet
            theme saved in a player's browser) are accounted for.
          </div>

          <div v-if="deleteDialog.error.value" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {{ deleteDialog.error.value }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="deleteDialog.close"
            >
              Cancel
            </button>
            <button
              type="button"
              class="flex-1 rounded-none border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
              :disabled="deleteDialog.disabled.value"
              @click="deleteDialog.confirm"
            >
              {{ deleteDialog.deleting.value ? 'Deleting...' : 'Delete' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Delete Selected (Gallery Final Pass) -- styled bulk confirmation,
         same shape as the single-delete dialog above but for a whole
         selection; see useMediaBulkDeleteDialog.ts for the staleness
         guards and the server-authoritative fresh scan this is driven
         by. -->
    <UModal
      :open="bulkDeleteDialog.open.value"
      title="Delete selected images?"
      :description="`This permanently removes ${bulkDeleteDialog.targets.value.length} file${bulkDeleteDialog.targets.value.length === 1 ? '' : 's'} from Directus. It cannot be undone.`"
      @update:open="bulkDeleteDialog.onOpenChange"
    >
      <template #body>
        <div class="grid gap-4">
          <div v-if="bulkDeleteDialog.usageChecking.value" class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/20 px-3 py-2 text-xs text-[#9f9278]">
            Checking current usage for {{ bulkDeleteDialog.targets.value.length }} file{{ bulkDeleteDialog.targets.value.length === 1 ? '' : 's' }}...
          </div>

          <div v-else-if="bulkDeleteDialog.usageError.value" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            <p>{{ bulkDeleteDialog.usageError.value }}</p>
            <button type="button" class="mt-2 underline" @click="bulkDeleteDialog.retryCheck">Retry check</button>
          </div>

          <template v-else>
            <div v-if="bulkDeleteDialog.inUseFiles.value.length" class="rounded-none border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <p class="font-semibold">In use -- blocked ({{ bulkDeleteDialog.inUseFiles.value.length }}):</p>
              <ul class="mt-1 space-y-0.5">
                <li v-for="file in bulkDeleteDialog.inUseFiles.value" :key="file.id" class="truncate">
                  {{ file.title || file.filename || file.id }}
                </li>
              </ul>
            </div>

            <div v-if="bulkDeleteDialog.unknownFiles.value.length" class="rounded-none border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              <p class="font-semibold">Usage could not be verified -- blocked ({{ bulkDeleteDialog.unknownFiles.value.length }}):</p>
              <ul class="mt-1 space-y-0.5">
                <li v-for="file in bulkDeleteDialog.unknownFiles.value" :key="file.id" class="truncate">
                  {{ file.title || file.filename || file.id }}
                </li>
              </ul>
            </div>

            <div v-if="bulkDeleteDialog.historyOnlyFiles.value.length" class="rounded-none border border-sky-500/20 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
              <p class="font-semibold">History only ({{ bulkDeleteDialog.historyOnlyFiles.value.length }}):</p>
              <ul class="mt-1 space-y-0.5">
                <li v-for="file in bulkDeleteDialog.historyOnlyFiles.value" :key="file.id" class="truncate">
                  {{ file.title || file.filename || file.id }}
                </li>
              </ul>
              <p class="mt-2">
                These only appear in saved revision history, not current content. Revision history is never
                rewritten -- restoring an old revision afterward may show missing artwork for these.
              </p>
            </div>

            <label v-if="bulkDeleteDialog.requiresAcknowledgement.value" class="flex items-start gap-2 text-xs text-[#d8ceb8]">
              <input v-model="bulkDeleteDialog.acknowledgeHistoryOnly.value" type="checkbox" class="mt-0.5">
              <span>I understand the history-only images above may still be referenced by saved revision history, and that deleting them is not reversible.</span>
            </label>

            <p class="text-xs text-[#9f9278]">
              {{ bulkDeleteDialog.deletableFiles.value.length }} of {{ bulkDeleteDialog.targets.value.length }} selected
              file{{ bulkDeleteDialog.targets.value.length === 1 ? '' : 's' }} will be deleted.
            </p>
          </template>

          <div v-if="bulkDeleteDialog.error.value" class="rounded-none border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {{ bulkDeleteDialog.error.value }}
          </div>

          <div class="flex gap-2">
            <button
              type="button"
              class="flex-1 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-sm text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)]"
              @click="bulkDeleteDialog.close"
            >
              Cancel
            </button>
            <button
              type="button"
              class="flex-1 rounded-none border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-200 transition hover:bg-red-500/20 disabled:opacity-50"
              :disabled="bulkDeleteDialog.disabled.value"
              @click="bulkDeleteDialog.confirm"
            >
              {{ bulkDeleteDialog.deleting.value ? 'Deleting...' : 'Delete' }}
            </button>
          </div>
        </div>
      </template>
    </UModal>
  </div>

  <WorldSearchFallbackDrawer :world-id="worldId" />
  </div>
</template>
