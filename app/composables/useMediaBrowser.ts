// useMediaBrowser -- Unified Gallery Pass 2, Section A (shared browser
// foundation). Extracts the listing/search/folder-navigation/upload/
// thumbnail behavior that was previously duplicated, with slightly
// different exact wiring, between app/pages/worlds/[id]/media.vue (the
// full Gallery) and WorldMediaPicker.vue (the picker overlay used by 11
// consumers -- see .github/docs/architecture/unified-media-gallery-plan.md
// §1's consumer inventory).
//
// WHAT STAYS OUT OF HERE, DELIBERATELY (per the task's own "keep
// host-specific responsibilities explicit" instruction, overriding the
// OLDER sketch in unified-media-gallery-plan.md §4/§8 which had proposed
// folding usage-scheddling in too):
//   - Usage scanning/scheduling (runUsageBatch, refreshUsage) -- Gallery-only.
//   - Delete confirmation and the delete call itself -- Gallery-only.
//   - Folder MANAGEMENT UI (create/rename/move) is exposed here as plain
//     actions callers may or may not invoke -- the Picker's host component
//     chooses not to render any UI for them, so it gets folder NAVIGATION
//     (browsing into a folder, searching within one) without ever gaining
//     folder management by accident.
//   - Selection/confirmation semantics (pick vs. double-click vs. "Use
//     This Image") -- these differ enough between hosts (Gallery just
//     opens a full-screen preview; Picker requires an explicit confirm
//     step) that they stay in each host component, not here.
//
// Each returned ref is a plain Vue ref/computed (imported explicitly, not
// relying on Nuxt's auto-import) so this composable can be unit-tested
// directly, like this repo's other tests/composables/*.test.ts coverage,
// without needing a mounted component or Nuxt's runtime. The one Nuxt-ism
// this file needs ($fetch) is taken as an injectable parameter defaulting
// to the global -- the same minimal DI seam, not a new pattern.
import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { buildCardThumbnailUrl } from '~/lib/media/thumbnail-url'

export type MediaFile = {
  id: string
  title: string
  filename: string
  type: string
  filesize: number
  uploadedOn: string | null
  modifiedOn?: string | null
  width?: number | null
  height?: number | null
  description?: string
  url: string
  folderId: string | null
}

export type MediaFolder = {
  id: string
  parentFolderId: string | null
  name: string
}

// 'all' = All Media (no folder filter, whole World). 'unfiled' = files
// with no folder. Any other string = that folder's own id. These three
// meanings, and ONLY these three, are also what server/api/worlds/[id]/
// media.get.ts's own `folder` query param recognizes -- see that route's
// header comment. Kept as plain strings (not an enum) since a folder id
// is itself a string.
export type FolderScope = 'all' | 'unfiled' | string

type Fetcher = typeof $fetch

export type UseMediaBrowserOptions = {
  fetcher?: Fetcher
  searchDebounceMs?: number
}

export function useMediaBrowser(worldId: Ref<string> | ComputedRef<string>, options: UseMediaBrowserOptions = {}) {
  const fetcher: Fetcher = options.fetcher || ($fetch as Fetcher)
  const debounceMs = options.searchDebounceMs ?? 250

  const search = ref('')
  const folderScope = ref<FolderScope>('all')

  const folders = ref<MediaFolder[]>([])
  const foldersLoading = ref(false)
  const foldersError = ref('')

  const files = ref<MediaFile[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref('')
  const hasMore = ref(false)
  const nextOffset = ref(0)
  // Boundary review correction -- `media.get.ts` returns `limitReached:
  // true` instead of ever clamping an absurd offset down and silently
  // re-serving an earlier page forever. Surfaced here so a host can show
  // an explicit "refine your search" state rather than a Load More button
  // that looks live but can never advance further (practically unreachable
  // in normal use -- MAX_OFFSET is 10,000,000 -- but a client must never
  // be left guessing why paging stopped working).
  const limitReached = ref(false)

  const uploading = ref(false)
  const uploadError = ref('')

  // Thumbnail retry bookkeeping -- identical to the logic previously
  // duplicated verbatim in media.vue and WorldMediaPicker.vue. Keyed by
  // file id, so a Gallery card and a Picker card for the SAME file (e.g.
  // if both were ever open at once) would independently track their own
  // failure/retry state -- each host owns its own instance of this
  // composable, so there is no cross-host sharing to worry about.
  const failedThumbnails = ref<Set<string>>(new Set())
  const retryTokens = ref<Record<string, number>>({})

  function thumbnailUrl(file: MediaFile) {
    return buildCardThumbnailUrl(file.url, retryTokens.value[file.id])
  }

  function onThumbnailError(file: MediaFile) {
    failedThumbnails.value = new Set(failedThumbnails.value).add(file.id)
  }

  function retryThumbnail(file: MediaFile) {
    const next = new Set(failedThumbnails.value)
    next.delete(file.id)
    failedThumbnails.value = next
    retryTokens.value = { ...retryTokens.value, [file.id]: Date.now() }
  }

  let requestSeq = 0
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  function cleanText(value: unknown) {
    return String(value || '').trim()
  }

  async function loadFolders() {
    const world = cleanText(worldId.value)
    if (!world) return

    foldersLoading.value = true
    foldersError.value = ''

    try {
      // Returns every folder in this World, flat, in one call --
      // folders.get.ts's own header comment. The client (breadcrumbs/
      // childFolders below) builds the tree locally; no query param
      // exists on this route to narrow the response.
      const response: any = await fetcher(`/api/worlds/${world}/media/folders`)
      folders.value = Array.isArray(response?.folders) ? response.folders : []
    } catch (err: any) {
      foldersError.value =
        err?.data?.statusMessage || err?.data?.message || err?.message || 'Could not load folders.'
    } finally {
      foldersLoading.value = false
    }
  }

  // Loads one page. `append: true` is "Load More" (keeps existing rows,
  // appends); `append: false` (the default) is a fresh load that replaces
  // the list entirely -- used on first load and whenever World/folder/
  // search changes underneath the current list.
  async function loadFiles({ append = false }: { append?: boolean } = {}) {
    const world = cleanText(worldId.value)
    if (!world) return

    const seq = ++requestSeq
    const offset = append ? nextOffset.value : 0

    if (append) loadingMore.value = true
    else loading.value = true
    error.value = ''

    try {
      const response: any = await fetcher(`/api/worlds/${world}/media`, {
        query: {
          search: search.value,
          folder: folderScope.value,
          offset
        }
      })

      // A newer load (World switch, folder change, a fresh search) has
      // since started -- this response is stale and must never be
      // applied, append or otherwise (same "ignore late responses"
      // requirement already established for the Gallery's usage batching).
      if (seq !== requestSeq) return

      const rows: MediaFile[] = Array.isArray(response?.files) ? response.files : []
      files.value = append ? [...files.value, ...rows] : rows
      hasMore.value = Boolean(response?.hasMore)
      nextOffset.value = Number(response?.nextOffset) || 0
      limitReached.value = Boolean(response?.limitReached)
    } catch (err: any) {
      if (seq !== requestSeq) return
      error.value =
        err?.data?.statusMessage || err?.data?.message || err?.message || 'Could not load media gallery.'
      if (!append) files.value = []
    } finally {
      if (seq === requestSeq) {
        loading.value = false
        loadingMore.value = false
      }
    }
  }

  function loadMore() {
    if (!hasMore.value || loading.value || loadingMore.value) return
    return loadFiles({ append: true })
  }

  function refresh() {
    return loadFiles({ append: false })
  }

  // World switch, folder change, or a (debounced) search change all reset
  // to a fresh first page and drop any stale selection/pagination state
  // from whatever was displayed before -- "World switches reset folder/
  // selection state and ignore late responses" is a hard requirement from
  // the task, not just a nicety.
  watch(worldId, () => {
    folderScope.value = 'all'
    search.value = ''
    loadFolders()
    refresh()
  })

  watch(folderScope, () => {
    refresh()
  })

  watch(search, () => {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => refresh(), debounceMs)
  })

  async function upload(file: File, folderId?: string | null) {
    const world = cleanText(worldId.value)
    if (!world) return null

    uploading.value = true
    uploadError.value = ''

    try {
      const form = new FormData()
      // Directus's multipart handler silently ignores every field
      // appended AFTER `file` (confirmed against a live instance -- see
      // upload.post.ts's own header comment) -- folderId/title/world_id
      // must all be appended before it.
      const destination = folderId === undefined ? folderScope.value : folderId
      if (destination && destination !== 'all' && destination !== 'unfiled') {
        form.append('folderId', destination)
      }
      form.append('title', file.name)
      form.append('file', file)

      const uploaded: any = await fetcher(`/api/worlds/${world}/media/upload`, {
        method: 'POST',
        body: form
      })

      await refresh()
      return uploaded
    } catch (err: any) {
      uploadError.value =
        err?.data?.statusMessage || err?.data?.message || err?.message || 'Failed to upload image.'
      return null
    } finally {
      uploading.value = false
    }
  }

  async function createFolder(name: string, parentFolderId: string | null = null) {
    const world = cleanText(worldId.value)
    if (!world) return null

    const folder: any = await fetcher(`/api/worlds/${world}/media/folders`, {
      method: 'POST',
      body: { name, parentFolderId }
    })
    await loadFolders()
    return folder?.folder || null
  }

  async function renameFolder(folderId: string, name: string) {
    const world = cleanText(worldId.value)
    if (!world) return null

    const folder: any = await fetcher(`/api/worlds/${world}/media/folders/${folderId}`, {
      method: 'PATCH',
      body: { name }
    })
    await loadFolders()
    return folder?.folder || null
  }

  // Gallery Final Pass -- reparents a FOLDER (not a file; see moveFile
  // below for that). The server (media-folders.ts's own moveFolder)
  // changes only this one folder's own parent_folder_id -- every file
  // inside it and every descendant folder keep their existing
  // folder_ref/parent_folder_id untouched, so a single loadFolders()
  // refetch is enough to pick up the new tree shape; there is no
  // per-file state here that would need an in-place patch the way
  // moveFile has. Deliberately does NOT touch folderScope -- the moved
  // folder's own id never changes, so simply not reassigning folderScope
  // IS "keep the moved folder selected," with the breadcrumbs/childFolders
  // computeds re-deriving themselves from the refreshed `folders.value`
  // the instant it lands.
  async function moveFolder(folderId: string, newParentFolderId: string | null) {
    const world = cleanText(worldId.value)
    if (!world) return null

    const result: any = await fetcher(`/api/worlds/${world}/media/folders/${folderId}`, {
      method: 'PATCH',
      body: { parentFolderId: newParentFolderId }
    })
    await loadFolders()
    return result?.folder || null
  }

  // GALLERY -- safe folder Delete (Part B). Empty-folder only; the server
  // (media-folders.ts's own deleteFolder) rejects a nonempty folder with a
  // clear 409 rather than this composable attempting any client-side
  // emptiness check of its own.
  async function deleteFolder(folderId: string) {
    const world = cleanText(worldId.value)
    if (!world) return

    await fetcher(`/api/worlds/${world}/media/folders/${folderId}`, {
      method: 'DELETE'
    })
    await loadFolders()
  }

  // Production acceptance follow-up -- a successful move used to always
  // `refresh()` afterward: a full re-fetch that replaces `files.value`
  // wholesale and sets `loading.value` true, which every host renders as
  // a full "Loading..." screen in place of the grid -- visually
  // indistinguishable from a page reload, and it discarded scroll
  // position, search, folder expansion, and any per-card UI state along
  // the way. A move changes exactly one file's `folderId`; update that
  // file in place instead. Only DROP it from the currently-displayed list
  // when the view is scoped to a specific folder (or Unfiled) it no
  // longer belongs to -- "All Media" shows every file regardless of
  // folder, so a moved file must stay visible there. Nothing here is
  // applied until the server call itself succeeds, so a FAILED move
  // leaves `files.value` -- and therefore the Folder `<select>`'s own
  // reactive `:value` binding -- completely untouched, which is already
  // the correct "restore prior state" behavior with no extra code.
  async function moveFile(fileId: string, folderId: string | null) {
    const world = cleanText(worldId.value)
    if (!world) return null

    const result: any = await fetcher(`/api/worlds/${world}/media/${fileId}/move`, {
      method: 'POST',
      body: { folderId }
    })

    const scope = folderScope.value
    const stillVisible = scope === 'all' || (scope === 'unfiled' ? folderId === null : folderId === scope)

    files.value = stillVisible
      ? files.value.map((file) => (file.id === fileId ? { ...file, folderId } : file))
      : files.value.filter((file) => file.id !== fileId)

    return result
  }

  function formatBytes(value: number) {
    const bytes = Number(value || 0)
    if (!bytes) return 'Unknown size'

    const units = ['B', 'KB', 'MB', 'GB']
    let size = bytes
    let index = 0

    while (size >= 1024 && index < units.length - 1) {
      size /= 1024
      index += 1
    }

    return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
  }

  function formatDate(value: unknown) {
    if (!value) return ''
    const date = new Date(value as string)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  }

  // Breadcrumbs for the current folderScope, root ("All Media") first.
  // Returns [] for 'all'/'unfiled' (those render their own fixed label in
  // the host template, not a breadcrumb trail).
  const breadcrumbs = computed<MediaFolder[]>(() => {
    if (folderScope.value === 'all' || folderScope.value === 'unfiled') return []

    const byId = new Map(folders.value.map((folder) => [folder.id, folder]))
    const trail: MediaFolder[] = []
    let current = byId.get(folderScope.value) || null
    let guard = 0

    while (current && guard < 32) {
      trail.unshift(current)
      current = current.parentFolderId ? byId.get(current.parentFolderId) || null : null
      guard += 1
    }

    return trail
  })

  const childFolders = computed<MediaFolder[]>(() => {
    const parentId = folderScope.value === 'all' || folderScope.value === 'unfiled' ? null : folderScope.value
    return folders.value.filter((folder) => folder.parentFolderId === parentId)
  })

  return {
    search,
    folderScope,
    folders,
    foldersLoading,
    foldersError,
    childFolders,
    breadcrumbs,
    files,
    loading,
    loadingMore,
    error,
    hasMore,
    limitReached,
    uploading,
    uploadError,
    failedThumbnails,
    thumbnailUrl,
    onThumbnailError,
    retryThumbnail,
    loadFolders,
    loadFiles: refresh,
    refresh,
    loadMore,
    upload,
    createFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    moveFile,
    formatBytes,
    formatDate
  }
}
