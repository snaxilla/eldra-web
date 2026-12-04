<script setup lang="ts">
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'
import { useMediaBrowser } from '~/composables/useMediaBrowser'
import type { MediaFile } from '~/composables/useMediaBrowser'
import { useMediaDeleteDialog } from '~/composables/useMediaDeleteDialog'

definePageMeta({
  layout: 'world-workspace'
})

type UsagePlace = {
  surface: string
  label: string
  protected: boolean
  kind: 'current' | 'history'
}

// Unified Gallery Pass 1/2 -- 'checking' and 'busy' are CLIENT-only
// states, never returned by the server (server/utils/media-usage.ts's own
// FileUsageStatus is 'in-use' | 'none' | 'unknown' | 'history-only').
// 'checking' is the state every displayed file starts in before its
// batch result arrives; 'busy' means the batch/detail request itself was
// rejected by the server's admission bound -- both must render distinctly
// from 'none', never silently falling through to "No references found."
type ClientUsageStatus = 'in-use' | 'none' | 'unknown' | 'history-only' | 'checking' | 'busy'

type FileUsage = {
  status: ClientUsageStatus
  places: UsagePlace[]
}

// DisplayMediaFile -- a listing row with its CLIENT-tracked usage state
// merged on. The server no longer attaches `usage` to a listing row at
// all (Unified Gallery Pass 1) -- it is always resolved on the client,
// starting from 'checking' and settling via the batch endpoint below.
type DisplayMediaFile = MediaFile & { usage: FileUsage }

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))

// Unified Gallery Pass 2, Section A -- shared listing/search/folder-nav/
// upload/thumbnail state now lives in useMediaBrowser, reused by this
// Gallery AND WorldMediaPicker.vue. What stays HERE, deliberately (per
// the task's own "keep host-specific responsibilities explicit"): usage
// scheduling, management controls (folder create/rename/move), and the
// delete confirmation flow below.
const browser = useMediaBrowser(worldId)

// Mirrors the original `await useFetch(...)` top-level await -- runs
// during SSR too (Nuxt's $fetch is universal), so the Gallery still
// server-renders its first page instead of flashing a client-only
// loading state on first visit.
await Promise.all([browser.loadFolders(), browser.refresh()])

const deleteError = ref('')
const deleteSuccess = ref('')
const selectedFile = ref<DisplayMediaFile | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)

function onThumbnailError(file: MediaFile) {
  browser.onThumbnailError(file)
}

// Unified Gallery Pass 1 -- usage is no longer part of the listing
// response at all. `usageState` is populated entirely client-side: every
// currently-listed file starts 'checking' and is resolved by ONE batch
// request for the whole displayed page (runUsageBatch below), never one
// request per card. Cleared on a genuine World switch so a stale result
// from a DIFFERENT World's file id can never survive into this World's
// render -- `usageRequestSeq` additionally guards against a slow response
// from a stale request landing AFTER a newer one has already started.
const usageState = ref<Record<string, FileUsage>>({})
const usageRefreshingId = ref('')
let usageAbortController: AbortController | null = null
let usageRequestSeq = 0

watch(worldId, () => {
  usageState.value = {}
  usageRefreshingId.value = ''
  usageAbortController?.abort()
  usageAbortController = null
  usageRequestSeq += 1
})

const files = computed<DisplayMediaFile[]>(() => {
  return browser.files.value.map((file) => ({
    ...file,
    usage: usageState.value[file.id] || { status: 'checking' as const, places: [] }
  }))
})

// Issues exactly ONE batch usage request for the whole currently-listed
// page of files -- never one per card. At most one batch is ever in
// flight: a new call aborts whatever previous one was still running and
// bumps `usageRequestSeq`, so an in-flight call's eventual response
// (success OR failure) is recognized as superseded and discarded rather
// than applied. A 503 from the server's admission bound is surfaced as an
// explicit 'busy' status, never folded into 'unknown' or 'none'.
async function runUsageBatch() {
  const targetWorldId = worldId.value
  const ids = browser.files.value.map((file) => file.id).filter(Boolean)

  if (!ids.length) return

  usageAbortController?.abort()
  const controller = new AbortController()
  usageAbortController = controller
  const seq = ++usageRequestSeq

  const checking = { ...usageState.value }
  for (const id of ids) {
    if (!checking[id]) checking[id] = { status: 'checking', places: [] }
  }
  usageState.value = checking

  try {
    const res: any = await $fetch(`/api/worlds/${targetWorldId}/media/usage-batch`, {
      method: 'POST',
      body: { fileIds: ids },
      signal: controller.signal
    })

    if (seq !== usageRequestSeq || targetWorldId !== worldId.value) return

    const next = { ...usageState.value }
    for (const id of ids) {
      next[id] = res?.usage?.[id] || { status: 'unknown', places: [] }
    }
    usageState.value = next
  } catch (error: any) {
    if (controller.signal.aborted) return
    if (seq !== usageRequestSeq || targetWorldId !== worldId.value) return

    const busy = Number(error?.statusCode ?? error?.response?.status) === 503
    const next = { ...usageState.value }
    for (const id of ids) {
      next[id] = { status: busy ? 'busy' : 'unknown', places: [] }
    }
    usageState.value = next
  }
}

// Fires on the initial load and after every listing refetch (search/
// folder change, explicit Refresh, Load More, post-upload/post-move/
// post-delete refresh) -- never automatically retried beyond that.
watch(() => browser.files.value, (value) => {
  if (Array.isArray(value) && value.length) runUsageBatch()
}, { immediate: true })

async function refreshUsage(file: DisplayMediaFile) {
  usageRefreshingId.value = file.id

  try {
    const res: any = await $fetch(`/api/worlds/${worldId.value}/media/${file.id}/usage`)
    usageState.value = { ...usageState.value, [file.id]: res.usage }
  } catch (error: any) {
    const busy = Number(error?.statusCode ?? error?.response?.status) === 503
    if (busy) {
      usageState.value = { ...usageState.value, [file.id]: { status: 'busy', places: [] } }
    }
  } finally {
    if (usageRefreshingId.value === file.id) usageRefreshingId.value = ''
  }
}

function usageStatusLabel(file: DisplayMediaFile) {
  const status = file.usage?.status
  if (status === 'checking') return 'Checking usage...'
  if (status === 'busy') return 'Usage check busy'
  if (status === 'in-use') return 'In use'
  if (status === 'unknown') return 'Usage unknown'
  if (status === 'history-only') return 'History only'
  return 'No references found'
}

function usageStatusClass(file: DisplayMediaFile) {
  const status = file.usage?.status
  if (status === 'checking') return 'border-[rgba(201,164,90,0.25)] bg-black/20 text-[#9f9278]'
  if (status === 'busy') return 'border-amber-500/25 bg-amber-500/10 text-amber-200'
  if (status === 'in-use') return 'border-amber-500/30 bg-amber-500/10 text-amber-200'
  if (status === 'unknown') return 'border-red-500/25 bg-red-500/10 text-red-200'
  if (status === 'history-only') return 'border-sky-500/25 bg-sky-500/10 text-sky-200'
  return 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
}

function selectFile(file: DisplayMediaFile) {
  selectedFile.value = file
}

function closePreview() {
  selectedFile.value = null
}

async function copyUrl(file: DisplayMediaFile) {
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

async function onUploadSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  if (!file) return

  deleteError.value = ''
  deleteSuccess.value = ''

  await browser.upload(file)

  if (input) input.value = ''
}

async function onMoveFileChange(file: DisplayMediaFile, event: Event) {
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
// Folder navigation/tree (Section B)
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

function goToFolder(folderId: string) {
  browser.folderScope.value = folderId
}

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

function formatDate(value: any) {
  return browser.formatDate(value)
}

// ---------------------------------------------------------------------
// Styled single-delete confirmation (Section E) -- replaces
// window.confirm. A FRESH usage check is fetched when the dialog opens
// (never trusting the badge/batch state already on the card -- that
// could be stale, or simply never resolved past 'checking'/'unknown').
// The server performs its OWN fresh check again at the moment of
// deletion (index.delete.ts) -- this dialog's check is for display and
// to gate the Delete button client-side; it is not a substitute for that
// server-side guarantee. The stale-check/stale-World guards live in
// useMediaDeleteDialog.ts itself (boundary review follow-up), extracted
// there so they are directly unit-testable.
// ---------------------------------------------------------------------
const deleteDialog = useMediaDeleteDialog<DisplayMediaFile>(worldId, {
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
  <div class="h-full overflow-y-auto bg-transparent">
    <div class="mx-auto max-w-[1500px] p-6">
      <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">World Media</div>
            <h1 class="mt-3 text-4xl font-semibold tracking-tight text-white">Media Gallery</h1>
            <p class="mt-2 max-w-3xl text-sm leading-7 text-[#d8ceb8]">
              Upload, organize, preview, copy, and delete Directus images used by this world.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <input
              ref="uploadInput"
              type="file"
              accept="image/*"
              class="hidden"
              @change="onUploadSelected"
            >

            <button
              type="button"
              class="rounded-none border border-[rgba(201,164,90,0.24)] px-4 py-2 text-sm text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)] hover:text-white"
              @click="openNewFolderDialog"
            >
              New Folder
            </button>

            <button
              v-if="currentFolder"
              type="button"
              class="rounded-none border border-[rgba(201,164,90,0.24)] px-4 py-2 text-sm text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)] hover:text-white"
              @click="openRenameFolderDialog"
            >
              Rename Folder
            </button>

            <button
              type="button"
              class="eldra-button rounded-none px-4 py-2 text-sm font-semibold disabled:opacity-50"
              :disabled="browser.uploading.value"
              @click="uploadInput?.click()"
            >
              {{ browser.uploading.value ? 'Uploading...' : 'Upload Image' }}
            </button>
          </div>
        </div>

        <!-- Breadcrumbs -- "All Media" root, then each folder down to the
             current scope. Each crumb navigates; the current (last) crumb
             is not a link. -->
        <div class="mt-5 flex flex-wrap items-center gap-1 text-xs text-[#9f9278]">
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
        </div>

        <div class="mt-6 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
          <input
            v-model="browser.search.value"
            type="search"
            placeholder="Search filename, title, or description..."
            class="eldra-input rounded-none px-4 py-3 text-sm"
          >

          <button
            type="button"
            class="eldra-button rounded-none px-4 py-3 text-sm"
            @click="browser.refresh()"
          >
            Refresh
          </button>
        </div>

        <div v-if="browser.uploadError.value" class="mt-4 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {{ browser.uploadError.value }}
        </div>

        <div v-if="deleteError" class="mt-4 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {{ deleteError }}
        </div>

        <div v-if="deleteSuccess" class="mt-4 rounded-none border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          {{ deleteSuccess }}
        </div>
      </section>

      <section class="mt-6 grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <!-- Folder tree -- All Media / Unfiled fixed roots, then the
             nested folder tree. Non-recursive selection: clicking a
             folder shows ONLY that folder's own files (Section C). -->
        <aside class="eldra-ornate-panel eldra-frame-corners rounded-none border p-3">
          <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">Folders</div>
          <ul class="mt-2 space-y-1 text-sm">
            <li>
              <button
                type="button"
                class="w-full rounded-none px-2 py-1.5 text-left transition"
                :class="browser.folderScope.value === 'all' ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
                @click="browser.folderScope.value = 'all'"
              >
                All Media
              </button>
            </li>
            <li>
              <button
                type="button"
                class="w-full rounded-none px-2 py-1.5 text-left transition"
                :class="browser.folderScope.value === 'unfiled' ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
                @click="browser.folderScope.value = 'unfiled'"
              >
                Unfiled
              </button>
            </li>
            <li v-for="row in folderTree" :key="row.id">
              <button
                type="button"
                class="w-full truncate rounded-none px-2 py-1.5 text-left transition"
                :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
                :class="browser.folderScope.value === row.id ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]' : 'text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.08)]'"
                @click="goToFolder(row.id)"
              >
                {{ row.name }}
              </button>
            </li>
          </ul>
        </aside>

        <div>
        <div v-if="browser.loading.value" class="eldra-ornate-panel eldra-frame-corners rounded-none border p-8 text-center text-[#d8ceb8]">
          Loading media...
        </div>

        <div v-else-if="browser.error.value" class="eldra-ornate-panel eldra-frame-corners rounded-none border p-8 text-center text-red-200">
          {{ browser.error.value }}
        </div>

        <div v-else-if="!files.length" class="eldra-ornate-panel eldra-frame-corners rounded-none border p-10 text-center">
          <div class="text-xl font-semibold text-white">No images found</div>
          <p class="mt-2 text-sm text-[#9f9278]">
            Upload your first image to start building the gallery.
          </p>
        </div>

        <div v-else class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          <article
            v-for="file in files"
            :key="file.id"
            class="eldra-ornate-panel eldra-frame-corners group overflow-hidden rounded-none border backdrop-blur-xl"
          >
            <button
              type="button"
              class="block w-full bg-black/20 text-left"
              @click="selectFile(file)"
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
                @error="onThumbnailError(file)"
              >
            </button>

            <div class="border-t border-[rgba(201,164,90,0.22)] p-4">
              <div class="truncate text-sm font-semibold text-[#fff7df]">
                {{ file.title || file.filename || file.id }}
              </div>

              <div class="mt-1 truncate text-xs text-[#9f9278]">
                {{ file.filename || file.id }}
              </div>

              <div class="mt-3 flex flex-wrap gap-2 text-[11px] text-[#9f9278]">
                <span class="eldra-gold-chip rounded-none border px-2 py-1">{{ file.type || 'image' }}</span>
                <span class="rounded-none border border-[rgba(201,164,90,0.18)] px-2 py-1">{{ browser.formatBytes(file.filesize) }}</span>
                <span v-if="formatDate(file.uploadedOn)" class="rounded-none border border-[rgba(201,164,90,0.18)] px-2 py-1">{{ formatDate(file.uploadedOn) }}</span>
              </div>

              <div class="mt-2">
                <span class="rounded-none border px-2 py-1 text-[11px]" :class="usageStatusClass(file)">
                  {{ usageStatusLabel(file) }}
                </span>
              </div>

              <details v-if="file.usage" class="mt-2 rounded-none border border-[rgba(201,164,90,0.14)] bg-black/20 p-2 text-[11px] text-[#9f9278]">
                <summary class="cursor-pointer select-none text-[#d8ceb8]">
                  Usage details{{ file.usage.places.length ? ` (${file.usage.places.length})` : '' }}
                </summary>

                <ul v-if="file.usage.places.length" class="mt-2 space-y-1">
                  <li v-for="(place, index) in file.usage.places" :key="index">{{ place.label }}</li>
                </ul>

                <p v-else-if="file.usage.status === 'checking'" class="mt-2">
                  Checking usage...
                </p>

                <p v-else-if="file.usage.status === 'busy'" class="mt-2">
                  Too many usage checks are running right now.
                  <button
                    type="button"
                    class="ml-1 underline disabled:opacity-50"
                    :disabled="usageRefreshingId === file.id"
                    @click.stop="refreshUsage(file)"
                  >
                    {{ usageRefreshingId === file.id ? 'Checking...' : 'Retry' }}
                  </button>
                </p>

                <p v-else-if="file.usage.status === 'unknown'" class="mt-2">
                  Could not fully verify this image's usage.
                  <button
                    type="button"
                    class="ml-1 underline disabled:opacity-50"
                    :disabled="usageRefreshingId === file.id"
                    @click.stop="refreshUsage(file)"
                  >
                    {{ usageRefreshingId === file.id ? 'Checking...' : 'Retry' }}
                  </button>
                </p>

                <p v-else-if="file.usage.status === 'none'" class="mt-2">
                  No references found among this World's maps, pins, entities, article text, timelines, or
                  settings. This does not guarantee the image is safe to delete -- images pasted into article
                  text as an external link, copies saved outside the app, or set as a character sheet's own
                  display theme (stored in each player's browser, not checkable from here) can't be verified.
                </p>
              </details>

              <label class="mt-3 block text-[11px] text-[#9f9278]">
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

              <div class="mt-4 flex gap-2">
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
          </article>
        </div>

        <div v-if="browser.hasMore.value" class="mt-6 text-center">
          <button
            type="button"
            class="eldra-button rounded-none px-6 py-3 text-sm disabled:opacity-50"
            :disabled="browser.loadingMore.value"
            @click="browser.loadMore()"
          >
            {{ browser.loadingMore.value ? 'Loading...' : 'Load More' }}
          </button>
        </div>

        <div v-else-if="browser.limitReached.value" class="mt-6 rounded-none border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-center text-xs text-amber-200">
          This folder has more results than can be paged through here. Narrow your search or browse a specific folder to see more.
        </div>
        </div>
      </section>
    </div>

    <Teleport to="body">
      <Transition
        enter-from-class="opacity-0"
        enter-active-class="transition duration-150"
        leave-to-class="opacity-0"
        leave-active-class="transition duration-150"
      >
        <div
          v-if="selectedFile"
          class="fixed inset-0 z-[9999] flex items-center justify-center bg-[#050505]/90 p-4 backdrop-blur-sm"
          @click.self="closePreview"
        >
          <div class="relative max-h-[92vh] max-w-[92vw]">
            <button
              type="button"
              class="absolute right-3 top-3 z-10 rounded-none border border-white/15 bg-black/65 px-3 py-2 text-sm text-white backdrop-blur transition hover:bg-black/85"
              @click="closePreview"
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
            {{ deleteDialog.blockedReason.value }}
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
  </div>

  <WorldSearchFallbackDrawer :world-id="worldId" />
  </div>
</template>
