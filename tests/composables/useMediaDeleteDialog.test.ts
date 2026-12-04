// Unit tests for app/composables/useMediaDeleteDialog.ts -- Unified
// Gallery Pass 2, Section E (styled single-delete confirmation),
// extracted out of media.vue's own inline script specifically so the
// stale-check/stale-World races below are directly testable (boundary
// review follow-up). Same injectable-`fetcher` DI pattern as
// useMediaBrowser.test.ts.
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useMediaDeleteDialog } from '../../app/composables/useMediaDeleteDialog'

function makeFetcher(impl: (url: string, opts?: any) => any) {
  return vi.fn(impl) as any
}

describe('useMediaDeleteDialog', () => {
  it('opening for a file fires a fresh usage check and populates status/places', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) {
        return Promise.resolve({ usage: { status: 'none', places: [] } })
      }
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1', title: 'Sword' })

    expect(dialog.usageStatus.value).toBe('none')
    expect(dialog.usageChecking.value).toBe(false)
    expect(dialog.disabled.value).toBe(false)
  })

  it('a 503 from the usage check resolves to a distinct "busy" status, which blocks deletion', async () => {
    const fetcher = makeFetcher(() => {
      const err: any = new Error('busy')
      err.statusCode = 503
      return Promise.reject(err)
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })

    expect(dialog.usageStatus.value).toBe('busy')
    expect(dialog.disabled.value).toBe(true)
  })

  // Boundary review -- "changing World/selection while a delete-dialog
  // check is pending cannot apply its result or acknowledgement to
  // another file."
  it('a slow usage check for file A that resolves AFTER the dialog moved on to file B never overwrites B\'s status', async () => {
    let resolveA: (value: any) => void = () => {}
    const fetcher = makeFetcher((url: string) => {
      if (url === '/api/worlds/6/media/file-A/usage') {
        return new Promise((resolve) => { resolveA = resolve })
      }
      if (url === '/api/worlds/6/media/file-B/usage') {
        return Promise.resolve({ usage: { status: 'history-only', places: [{ surface: 'x', label: 'Referenced by 1 saved revision', protected: false, kind: 'history' }] } })
      }
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })

    const openA = dialog.openFor({ id: 'file-A', title: 'A' })
    // Before A's check resolves, the user opens B instead (A's request is
    // still in flight).
    await dialog.openFor({ id: 'file-B', title: 'B' })
    expect(dialog.target.value?.id).toBe('file-B')
    expect(dialog.usageStatus.value).toBe('history-only')

    // A's slow response finally arrives -- must be discarded, not applied
    // over B's already-resolved, correct state.
    resolveA({ usage: { status: 'in-use', places: [{ surface: 'y', label: 'Used by something', protected: false, kind: 'current' }] } })
    await openA
    await Promise.resolve()

    expect(dialog.target.value?.id).toBe('file-B')
    expect(dialog.usageStatus.value).toBe('history-only')
  })

  it('acknowledging history-only on file A does not leak into a freshly-opened dialog for file B', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) return Promise.resolve({ usage: { status: 'history-only', places: [] } })
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-A' })
    dialog.acknowledgeHistoryOnly.value = true
    expect(dialog.disabled.value).toBe(false)

    await dialog.openFor({ id: 'file-B' })
    expect(dialog.acknowledgeHistoryOnly.value).toBe(false)
    expect(dialog.disabled.value).toBe(true)
  })

  it('a World switch closes the dialog -- a dialog referencing a file from the old World never lingers open', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) return Promise.resolve({ usage: { status: 'none', places: [] } })
      return Promise.resolve({ success: true })
    })

    const worldId = ref('6')
    const dialog = useMediaDeleteDialog(worldId, { fetcher })
    await dialog.openFor({ id: 'file-1' })
    expect(dialog.open.value).toBe(true)

    worldId.value = '7'
    await Promise.resolve()

    expect(dialog.open.value).toBe(false)
    expect(dialog.target.value).toBeNull()
  })

  it('a pending check\'s response arriving after a World switch is also discarded (target is already null)', async () => {
    let resolveCheck: (value: any) => void = () => {}
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) return new Promise((resolve) => { resolveCheck = resolve })
      return Promise.resolve({ success: true })
    })

    const worldId = ref('6')
    const dialog = useMediaDeleteDialog(worldId, { fetcher })
    const opening = dialog.openFor({ id: 'file-1' })

    worldId.value = '7'
    await Promise.resolve()
    expect(dialog.target.value).toBeNull()

    resolveCheck({ usage: { status: 'in-use', places: [] } })
    await opening

    // Still null/checking-false -- the stale response never resurrected
    // a dialog for a file from the World just left.
    expect(dialog.target.value).toBeNull()
    expect(dialog.usageChecking.value).toBe(false)
  })

  it('confirm() is a no-op while blocked (in-use), even if acknowledgeHistoryOnly is somehow true', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) return Promise.resolve({ usage: { status: 'in-use', places: [{ surface: 'x', label: 'Used', protected: false, kind: 'current' }] } })
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })
    dialog.acknowledgeHistoryOnly.value = true

    await dialog.confirm()

    const deleteCalls = fetcher.mock.calls.filter(([, opts]: any[]) => opts?.method === 'DELETE')
    expect(deleteCalls).toHaveLength(0)
    expect(dialog.open.value).toBe(true)
  })

  it('confirm() sends acknowledgeHistoryOnly and calls onDeleted on success', async () => {
    const fetcher = makeFetcher((url: string, opts: any) => {
      if (url.endsWith('/usage')) return Promise.resolve({ usage: { status: 'history-only', places: [] } })
      if (opts?.method === 'DELETE') return Promise.resolve({ success: true })
      return Promise.resolve({})
    })
    const onDeleted = vi.fn()

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher, onDeleted })
    await dialog.openFor({ id: 'file-1' })
    dialog.acknowledgeHistoryOnly.value = true

    await dialog.confirm()

    const deleteCall = fetcher.mock.calls.find(([, opts]: any[]) => opts?.method === 'DELETE')
    expect(deleteCall?.[1]?.body).toEqual({ acknowledgeHistoryOnly: true })
    expect(onDeleted).toHaveBeenCalledWith({ id: 'file-1' })
    expect(dialog.open.value).toBe(false)
  })

  it('a failed delete leaves the dialog open with an inline error, never silently closing', async () => {
    const fetcher = makeFetcher((url: string, opts: any) => {
      if (url.endsWith('/usage')) return Promise.resolve({ usage: { status: 'none', places: [] } })
      if (opts?.method === 'DELETE') {
        const err: any = new Error('New current usage appeared')
        err.data = { statusMessage: 'This image is still used by: Map Alpha' }
        return Promise.reject(err)
      }
      return Promise.resolve({})
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })

    await dialog.confirm()

    expect(dialog.open.value).toBe(true)
    expect(dialog.error.value).toBe('This image is still used by: Map Alpha')
    expect(dialog.deleting.value).toBe(false)
  })

  // Production acceptance follow-up -- a request failure (network, auth,
  // a 500) must resolve to a DISTINCT 'error' status, never reuse
  // 'unknown' (which now means "the server completed a scan and
  // explicitly reported it was incomplete"). Collapsing the two was the
  // actual cause of the owner's generic, undiagnosable "usage could not
  // be fully verified" dialog.
  it('a genuine request failure (non-503, e.g. a 500) resolves to a distinct "error" status, not "unknown"', async () => {
    const fetcher = makeFetcher(() => {
      const err: any = new Error('Internal Server Error')
      err.statusCode = 500
      return Promise.reject(err)
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })

    expect(dialog.usageStatus.value).toBe('error')
    expect(dialog.disabled.value).toBe(true)
    expect(dialog.blockedReason.value).toContain('request failed')
  })

  it('a network failure (no statusCode at all) also resolves to "error", not "unknown"', async () => {
    const fetcher = makeFetcher(() => Promise.reject(new Error('fetch failed')))

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })

    expect(dialog.usageStatus.value).toBe('error')
  })

  it('a genuine server-reported unknown includes failedSurfaces in the blocked reason', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) {
        return Promise.resolve({
          usage: { status: 'unknown', places: [], diagnostics: { failedSurfaces: ['Maps'] } }
        })
      }
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })

    expect(dialog.usageStatus.value).toBe('unknown')
    expect(dialog.failedSurfaces.value).toEqual(['Maps'])
    expect(dialog.blockedReason.value).toContain('Maps')
  })

  it('canRetry is true for busy/error/unknown, false for a confident result, and retryCheck re-runs the same check', async () => {
    let call = 0
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) {
        call += 1
        if (call === 1) {
          const err: any = new Error('boom')
          err.statusCode = 500
          return Promise.reject(err)
        }
        return Promise.resolve({ usage: { status: 'none', places: [] } })
      }
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })

    expect(dialog.usageStatus.value).toBe('error')
    expect(dialog.canRetry.value).toBe(true)

    await dialog.retryCheck()

    expect(call).toBe(2)
    expect(dialog.usageStatus.value).toBe('none')
    expect(dialog.canRetry.value).toBe(false)
    expect(dialog.disabled.value).toBe(false)
  })

  it('retryCheck is a no-op while a check is already in flight, and a no-op with no target', async () => {
    let resolveCheck: (value: any) => void = () => {}
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) return new Promise((resolve) => { resolveCheck = resolve })
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })

    // No target yet -- retryCheck must not throw or fetch.
    await dialog.retryCheck()
    expect(fetcher).not.toHaveBeenCalled()

    const opening = dialog.openFor({ id: 'file-1' })
    expect(dialog.usageChecking.value).toBe(true)

    // A check is already in flight -- a second retryCheck call must not
    // start an overlapping one.
    await dialog.retryCheck()
    expect(fetcher).toHaveBeenCalledTimes(1)

    resolveCheck({ usage: { status: 'none', places: [] } })
    await opening
  })

  // A STALE retryCheck response (the dialog moved on before it resolved)
  // must be discarded exactly like openFor's own stale response --
  // retryCheck shares the same guarded runUsageCheck internally.
  it('a stale retryCheck response for file A is discarded once the dialog has moved on to file B', async () => {
    let resolveRetry: (value: any) => void = () => {}
    let call = 0
    const fetcher = makeFetcher((url: string) => {
      if (url === '/api/worlds/6/media/file-A/usage') {
        call += 1
        if (call === 1) {
          const err: any = new Error('boom')
          err.statusCode = 500
          return Promise.reject(err)
        }
        return new Promise((resolve) => { resolveRetry = resolve })
      }
      if (url === '/api/worlds/6/media/file-B/usage') {
        return Promise.resolve({ usage: { status: 'none', places: [] } })
      }
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-A' })
    expect(dialog.usageStatus.value).toBe('error')

    const retrying = dialog.retryCheck()
    await dialog.openFor({ id: 'file-B' })
    expect(dialog.target.value?.id).toBe('file-B')
    expect(dialog.usageStatus.value).toBe('none')

    resolveRetry({ usage: { status: 'in-use', places: [{ surface: 'x', label: 'Used', protected: false, kind: 'current' }] } })
    await retrying

    expect(dialog.target.value?.id).toBe('file-B')
    expect(dialog.usageStatus.value).toBe('none')
  })

  it('cancel/close never issues a delete request', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/usage')) return Promise.resolve({ usage: { status: 'none', places: [] } })
      return Promise.resolve({ success: true })
    })

    const dialog = useMediaDeleteDialog(ref('6'), { fetcher })
    await dialog.openFor({ id: 'file-1' })
    dialog.close()
    dialog.onOpenChange(false)

    const deleteCalls = fetcher.mock.calls.filter(([, opts]: any[]) => opts?.method === 'DELETE')
    expect(deleteCalls).toHaveLength(0)
    expect(dialog.open.value).toBe(false)
    expect(dialog.target.value).toBeNull()
  })
})
