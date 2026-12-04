// useMediaDeleteDialog -- Unified Gallery Pass 2, Section E (styled
// single-delete confirmation). Extracted out of app/pages/worlds/[id]/media.vue's
// own inline script (boundary review follow-up) so the stale-check/
// stale-World guards below are directly unit-testable, the same reason
// useMediaBrowser.ts exists as its own module rather than living inline in
// a .vue file.
//
// Gallery-only, by design (see useMediaBrowser.ts's own header on the
// Section A split): delete confirmation is explicitly NOT part of the
// shared browser core, and WorldMediaPicker.vue never imports this file.
import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'

export type DeleteDialogUsageStatus = 'checking' | 'busy' | 'in-use' | 'unknown' | 'history-only' | 'none'

export type DeleteDialogUsagePlace = {
  surface: string
  label: string
  protected: boolean
  kind: 'current' | 'history'
}

// Minimal shape this module itself reads. Generic over `TFile` below so a
// caller's `target`/`onDeleted`/`openFor` keep the CALLER's own richer file
// type (e.g. media.vue's DisplayMediaFile, which also carries `url` for
// `browser.thumbnailUrl()`) rather than forcing a lossy cast back to it at
// every template read site.
export type DeleteDialogFile = {
  id: string
  title?: string
  filename?: string
}

type Fetcher = typeof $fetch

export type UseMediaDeleteDialogOptions<TFile extends DeleteDialogFile> = {
  fetcher?: Fetcher
  // Fires once a delete request actually succeeds against the server,
  // regardless of whether THIS dialog instance is still showing that
  // file (the deletion is real either way -- a page-level refresh/
  // selection-clear must still happen). Never gates listing/selection
  // cleanup on dialog staleness, only the dialog's OWN displayed state
  // (error/deleting) does that below.
  onDeleted?: (file: TFile) => void | Promise<void>
}

export function useMediaDeleteDialog<TFile extends DeleteDialogFile = DeleteDialogFile>(
  worldId: Ref<string> | ComputedRef<string>,
  options: UseMediaDeleteDialogOptions<TFile> = {}
) {
  const fetcher: Fetcher = options.fetcher || ($fetch as Fetcher)

  const open = ref(false)
  const target = ref<TFile | null>(null)
  const usageChecking = ref(false)
  const usageStatus = ref<DeleteDialogUsageStatus>('checking')
  const usagePlaces = ref<DeleteDialogUsagePlace[]>([])
  const acknowledgeHistoryOnly = ref(false)
  const deleting = ref(false)
  const error = ref('')

  function cleanWorldId() {
    return String(worldId.value || '').trim()
  }

  // Boundary review -- "changing World/selection while a delete-dialog
  // check is pending cannot apply its result or acknowledgement to
  // another file." `target.value?.id !== file.id` is checked again after
  // EVERY await below: by the time a fresh usage check resolves, the
  // dialog may have been closed, reassigned to a different file (the
  // user clicked Delete on another card before this one's check
  // finished), or reset entirely by a World switch (the watcher below) --
  // any of which changes `target`, so a stale response is discarded
  // rather than overwriting whatever this dialog is NOW showing.
  async function openFor(file: TFile) {
    target.value = file
    open.value = true
    error.value = ''
    acknowledgeHistoryOnly.value = false
    deleting.value = false
    usageChecking.value = true
    usageStatus.value = 'checking'
    usagePlaces.value = []

    const world = cleanWorldId()

    try {
      const res: any = await fetcher(`/api/worlds/${world}/media/${file.id}/usage`)
      if (target.value?.id !== file.id) return
      usageStatus.value = res?.usage?.status || 'unknown'
      usagePlaces.value = Array.isArray(res?.usage?.places) ? res.usage.places : []
    } catch (err: any) {
      if (target.value?.id !== file.id) return
      const busy = Number(err?.statusCode ?? err?.response?.status) === 503
      usageStatus.value = busy ? 'busy' : 'unknown'
    } finally {
      if (target.value?.id === file.id) usageChecking.value = false
    }
  }

  function close() {
    open.value = false
    target.value = null
    error.value = ''
    acknowledgeHistoryOnly.value = false
    // Boundary review fix -- `usageChecking` must be reset HERE, not only
    // in openFor's own `finally`. That finally only flips it back to
    // false when its OWN file still matches `target` at the time it
    // resolves; closing the dialog (directly, or via the World-switch
    // watcher below) sets `target` to null first, so a check that was
    // still in flight at the moment of close would otherwise find its
    // `finally` guard permanently skipped once it does resolve, leaving
    // `usageChecking` stuck true forever with no dialog open to show it.
    usageChecking.value = false
    usageStatus.value = 'checking'
    usagePlaces.value = []
  }

  // Cancel/Escape (UModal's own `v-model:open` closing path -- backdrop
  // click or Escape) must behave identically to the explicit Cancel
  // button: never delete, never leave stale target/error state behind
  // for the next file's dialog.
  function onOpenChange(value: boolean) {
    if (!value) close()
  }

  const blockedReason = computed(() => {
    if (usageChecking.value) return ''
    const status = usageStatus.value
    if (status === 'in-use') return 'This image is currently referenced by live content in this World and cannot be deleted.'
    if (status === 'busy') return 'Too many usage checks are running right now. Please wait and try again.'
    if (status === 'unknown') return "This image's usage could not be fully verified, so deletion is blocked."
    return ''
  })

  const requiresAcknowledgement = computed(() => usageStatus.value === 'history-only')

  const disabled = computed(() => {
    if (usageChecking.value || deleting.value) return true
    if (blockedReason.value) return true
    if (requiresAcknowledgement.value && !acknowledgeHistoryOnly.value) return true
    return false
  })

  async function confirm() {
    const file = target.value
    // Duplicate-submission guard -- `deleting.value` is also folded into
    // `disabled` above (the button is already disabled mid-flight), but
    // this is the authoritative guard against a second call (e.g. a
    // queued Enter-key repeat) slipping through.
    if (!file || deleting.value || disabled.value) return

    deleting.value = true
    error.value = ''

    const world = cleanWorldId()

    try {
      await fetcher(`/api/worlds/${world}/media/${file.id}`, {
        method: 'DELETE',
        body: { acknowledgeHistoryOnly: acknowledgeHistoryOnly.value }
      })

      // The deletion genuinely succeeded against the server regardless of
      // whether this dialog instance still refers to `file` -- only the
      // DIALOG's own close is gated on staleness (closing a dialog that
      // has since moved on to a different file would wrongly dismiss
      // THAT file's own in-progress dialog); `onDeleted` always fires so
      // listing/selection cleanup stays correct either way.
      if (target.value?.id === file.id) close()
      await options.onDeleted?.(file)
    } catch (err: any) {
      // Deliberately does NOT close the dialog on failure -- e.g. the
      // server's own fresh check found new current usage that appeared
      // after this dialog opened, or the admission bound rejected it.
      // Only surface the error if this dialog still refers to the file
      // the failed request was actually for.
      if (target.value?.id !== file.id) return
      error.value = err?.data?.statusMessage || err?.data?.message || err?.message || 'Could not delete image.'
    } finally {
      if (target.value?.id === file.id) deleting.value = false
    }
  }

  // A dialog referencing a file from the World just navigated away from
  // must never linger open with another World's file still showing --
  // same "World switches reset state" requirement already established
  // for useMediaBrowser's own listing state.
  watch(worldId, () => {
    close()
  })

  return {
    open,
    target,
    usageChecking,
    usageStatus,
    usagePlaces,
    acknowledgeHistoryOnly,
    deleting,
    error,
    blockedReason,
    requiresAcknowledgement,
    disabled,
    openFor,
    close,
    onOpenChange,
    confirm
  }
}
