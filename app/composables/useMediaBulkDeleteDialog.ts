// useMediaBulkDeleteDialog -- Gallery Final Pass (Delete Selected).
// Mirrors useMediaDeleteDialog.ts's own split (dialog-open usage check
// purely for DISPLAY/acknowledgement-gating; the server performs its own
// independent, fresh scan at actual submit time) but for a whole
// selection at once, via the existing usage-batch.post.ts endpoint for
// the display check and the new delete-batch.post.ts endpoint for the
// actual delete.
//
// Gallery-only, same reasoning as useMediaDeleteDialog.ts's own header --
// WorldMediaPicker.vue never imports this file.
import { computed, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'

export type BulkDeleteFile = {
  id: string
  title?: string
  filename?: string
}

export type BulkDeleteFileUsage = {
  status: 'checking' | 'in-use' | 'unknown' | 'history-only' | 'none'
  places: { surface: string; label: string; protected: boolean; kind: 'current' | 'history' }[]
  failedSurfaces: string[]
}

export type BulkDeleteOutcome =
  | { status: 'deleted' }
  | { status: 'blocked'; reason: string; usageStatus: string; failedSurfaces?: string[] }
  | { status: 'failed'; error: string }

type Fetcher = typeof $fetch

export type UseMediaBulkDeleteDialogOptions<TFile extends BulkDeleteFile> = {
  fetcher?: Fetcher
  // Fires once per file the server actually confirmed deleted, after the
  // submit request completes -- same "fires regardless of dialog
  // staleness, only the dialog's own displayed state is staleness-gated"
  // rule as useMediaDeleteDialog.ts's own onDeleted.
  onDeleted?: (files: TFile[]) => void | Promise<void>
}

export function useMediaBulkDeleteDialog<TFile extends BulkDeleteFile = BulkDeleteFile>(
  worldId: Ref<string> | ComputedRef<string>,
  options: UseMediaBulkDeleteDialogOptions<TFile> = {}
) {
  const fetcher: Fetcher = options.fetcher || ($fetch as Fetcher)

  const open = ref(false)
  // shallowRef, not ref -- a generic `ref<TFile[]>` unwraps its element
  // type through Vue's UnwrapRefSimple, which does not resolve back to
  // exactly `TFile` for a generic type parameter (a real TS/Vue generics
  // limitation, not a typo); every read of `targets.value` then widens to
  // something no longer assignable to a `TFile[]`-typed parameter.
  // `shallowRef` skips that unwrapping entirely -- fine here since each
  // TFile is plain id/title/filename data with no reactive internals this
  // dialog ever needs to track.
  const targets = shallowRef<TFile[]>([])
  const usageChecking = ref(false)
  const usageError = ref('')
  const usageByFile = ref<Map<string, BulkDeleteFileUsage>>(new Map())
  const acknowledgeHistoryOnly = ref(false)
  const deleting = ref(false)
  const error = ref('')
  const lastOutcomes = ref<Map<string, BulkDeleteOutcome>>(new Map())

  function cleanWorldId() {
    return String(worldId.value || '').trim()
  }

  // Same staleness guard as useMediaDeleteDialog.ts's runUsageCheck:
  // discards a response if the dialog has since closed or been reopened
  // for a different selection (compares the whole id SET, not just dialog
  // open/closed, since re-opening for a different selection without
  // fully closing first is also possible via a direct openFor call).
  function currentIds() {
    return new Set(targets.value.map((file) => file.id))
  }

  async function runUsageCheck(files: TFile[]) {
    usageChecking.value = true
    usageError.value = ''
    usageByFile.value = new Map()

    const world = cleanWorldId()
    const ids = files.map((file) => file.id)

    try {
      const res: any = await fetcher(`/api/worlds/${world}/media/usage-batch`, {
        method: 'POST',
        body: { fileIds: ids }
      })
      if (!sameIdSet(currentIds(), ids)) return

      const next = new Map<string, BulkDeleteFileUsage>()
      for (const id of ids) {
        const entry = res?.usage?.[id]
        next.set(id, {
          status: entry?.status || 'unknown',
          places: Array.isArray(entry?.places) ? entry.places : [],
          failedSurfaces: Array.isArray(entry?.diagnostics?.failedSurfaces) ? entry.diagnostics.failedSurfaces : []
        })
      }
      usageByFile.value = next
    } catch (err: any) {
      if (!sameIdSet(currentIds(), ids)) return
      usageError.value =
        Number(err?.statusCode ?? err?.response?.status) === 503
          ? 'Too many usage checks are running right now. Please wait and try again.'
          : err?.data?.statusMessage || err?.data?.message || err?.message || "Could not check this selection's usage."
    } finally {
      if (sameIdSet(currentIds(), ids)) usageChecking.value = false
    }
  }

  function sameIdSet(current: Set<string>, ids: string[]) {
    return ids.length === current.size && ids.every((id) => current.has(id))
  }

  async function openFor(files: TFile[]) {
    targets.value = files
    open.value = true
    error.value = ''
    acknowledgeHistoryOnly.value = false
    deleting.value = false
    lastOutcomes.value = new Map()
    await runUsageCheck(files)
  }

  function retryCheck() {
    if (usageChecking.value || !targets.value.length) return
    return runUsageCheck(targets.value)
  }

  function close() {
    open.value = false
    targets.value = []
    error.value = ''
    acknowledgeHistoryOnly.value = false
    usageChecking.value = false
    usageError.value = ''
    usageByFile.value = new Map()
  }

  // Cancel/Escape (UModal's own v-model:open closing path) must never
  // submit -- same rule as every other dialog in this codebase.
  function onOpenChange(value: boolean) {
    if (!value) close()
  }

  // Display-only grouping, derived from the dialog-open usage check --
  // the server's OWN fresh scan at submit time is the actual authority;
  // this is purely for showing the confirmation UI before that happens.
  const inUseFiles = computed(() => targets.value.filter((f) => usageByFile.value.get(f.id)?.status === 'in-use'))
  const unknownFiles = computed(() => targets.value.filter((f) => usageByFile.value.get(f.id)?.status === 'unknown'))
  const historyOnlyFiles = computed(() => targets.value.filter((f) => usageByFile.value.get(f.id)?.status === 'history-only'))
  const deletableFiles = computed(() =>
    targets.value.filter((f) => {
      const status = usageByFile.value.get(f.id)?.status
      return status === 'none' || (status === 'history-only' && acknowledgeHistoryOnly.value)
    })
  )

  const requiresAcknowledgement = computed(() => historyOnlyFiles.value.length > 0)

  const disabled = computed(() => {
    if (usageChecking.value || deleting.value) return true
    if (!deletableFiles.value.length) return true
    if (requiresAcknowledgement.value && !acknowledgeHistoryOnly.value) return true
    return false
  })

  async function confirm() {
    if (!targets.value.length || deleting.value || disabled.value) return

    deleting.value = true
    error.value = ''

    const world = cleanWorldId()
    const ids = targets.value.map((file) => file.id)
    const requestTargets = targets.value

    try {
      const res: any = await fetcher(`/api/worlds/${world}/media/delete-batch`, {
        method: 'POST',
        body: { fileIds: ids, acknowledgeHistoryOnly: acknowledgeHistoryOnly.value }
      })

      const outcomes = new Map<string, BulkDeleteOutcome>()
      for (const id of ids) {
        outcomes.set(id, res?.results?.[id] || { status: 'failed', error: 'No result returned.' })
      }
      lastOutcomes.value = outcomes

      const deletedFiles = requestTargets.filter((file) => outcomes.get(file.id)?.status === 'deleted')
      const remaining = requestTargets.filter((file) => outcomes.get(file.id)?.status !== 'deleted')

      await options.onDeleted?.(deletedFiles)

      if (!remaining.length) {
        close()
      } else if (sameIdSet(currentIds(), ids)) {
        // Keep only the blocked/failed files selected in the dialog, so a
        // retry (after moving/unlinking a reference, or re-checking the
        // acknowledgement box) operates on exactly what's left -- never
        // re-attempting files that already succeeded.
        targets.value = remaining
        acknowledgeHistoryOnly.value = false
        await runUsageCheck(remaining)
      }
    } catch (err: any) {
      // No concurrent re-entry is possible here (confirm() itself is
      // guarded by `deleting.value`/`disabled.value` at the top, and
      // `targets` is only ever reassigned by THIS call's own try block
      // above, never externally while a submit is in flight) -- unlike
      // useMediaDeleteDialog.ts's per-file staleness guard, there is no
      // "another call already moved on" case to protect against here.
      error.value = err?.data?.statusMessage || err?.data?.message || err?.message || 'Could not delete selected images.'
    } finally {
      deleting.value = false
    }
  }

  // Same World-switch safety as useMediaDeleteDialog.ts's own watcher.
  watch(worldId, () => {
    close()
  })

  return {
    open,
    targets,
    usageChecking,
    usageError,
    usageByFile,
    acknowledgeHistoryOnly,
    deleting,
    error,
    lastOutcomes,
    inUseFiles,
    unknownFiles,
    historyOnlyFiles,
    deletableFiles,
    requiresAcknowledgement,
    disabled,
    openFor,
    retryCheck,
    close,
    onOpenChange,
    confirm
  }
}
