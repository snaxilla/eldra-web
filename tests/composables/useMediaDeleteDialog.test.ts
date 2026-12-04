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
