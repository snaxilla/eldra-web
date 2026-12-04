// Unit tests for app/composables/useMediaBrowser.ts -- Unified Gallery
// Pass 2, Section A (shared browser foundation). The composable takes an
// injectable `fetcher` (same minimal DI seam this repo's other composable
// tests use for Nuxt auto-imports it has no shim for -- see useAuth.test.ts's
// own header) so these tests run under plain Vitest with no mounted
// component and no Nuxt runtime.
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useMediaBrowser } from '../../app/composables/useMediaBrowser'

function makeFetcher(impl: (url: string, opts?: any) => any) {
  return vi.fn(impl) as any
}

function fileRow(id: string, overrides: Record<string, any> = {}) {
  return { id, title: id, filename: id, type: 'image/png', filesize: 10, uploadedOn: null, url: `/api/assets/${id}`, folderId: null, ...overrides }
}

describe('useMediaBrowser', () => {
  it('loads the first page on mount with folder=all and offset=0', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/media')) return Promise.resolve({ files: [fileRow('f1')], hasMore: false, nextOffset: 1 })
      return Promise.resolve({ folders: [] })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()

    expect(fetcher).toHaveBeenCalledWith('/api/worlds/6/media', expect.objectContaining({
      query: { search: '', folder: 'all', offset: 0 }
    }))
    expect(browser.files.value.map((f) => f.id)).toEqual(['f1'])
    expect(browser.hasMore.value).toBe(false)
  })

  it('folder scope change (navigating into a folder) re-queries with that folder id and resets to offset 0', async () => {
    const calls: any[] = []
    const fetcher = makeFetcher((url: string, opts: any) => {
      calls.push([url, opts?.query])
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()

    browser.folderScope.value = '42'
    await nextTick()
    await vi.waitFor(() => expect(calls.some(([, q]) => q?.folder === '42')).toBe(true))
  })

  it('search changes are debounced into a single reload', async () => {
    vi.useFakeTimers()
    const fetcher = makeFetcher(() => Promise.resolve({ files: [], hasMore: false, nextOffset: 0 }))
    const browser = useMediaBrowser(ref('6'), { fetcher, searchDebounceMs: 250 })
    await browser.refresh()
    fetcher.mockClear()

    browser.search.value = 's'
    browser.search.value = 'sw'
    browser.search.value = 'sword'
    await vi.advanceTimersByTimeAsync(250)

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('/api/worlds/6/media', expect.objectContaining({
      query: { search: 'sword', folder: 'all', offset: 0 }
    }))
    vi.useRealTimers()
  })

  it('loadMore appends rows using nextOffset rather than replacing the list', async () => {
    let page = 0
    const fetcher = makeFetcher(() => {
      page += 1
      if (page === 1) return Promise.resolve({ files: [fileRow('a'), fileRow('b')], hasMore: true, nextOffset: 2 })
      return Promise.resolve({ files: [fileRow('c')], hasMore: false, nextOffset: 3 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()
    await browser.loadMore()

    expect(browser.files.value.map((f) => f.id)).toEqual(['a', 'b', 'c'])
    expect(browser.hasMore.value).toBe(false)
  })

  it('loadMore is a no-op once hasMore is false', async () => {
    const fetcher = makeFetcher(() => Promise.resolve({ files: [fileRow('a')], hasMore: false, nextOffset: 1 }))
    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()
    fetcher.mockClear()

    await browser.loadMore()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('a stale (superseded) load response is discarded, never applied over a newer one', async () => {
    let resolveFirst: (value: any) => void = () => {}
    const fetcher = makeFetcher((url: string, opts: any) => {
      if (opts?.query?.offset === 0 && opts?.query?.folder === 'all' && fetcher.mock.calls.length === 1) {
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      return Promise.resolve({ files: [fileRow('second')], hasMore: false, nextOffset: 1 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    const firstLoad = browser.refresh()
    const secondLoad = browser.refresh()
    await secondLoad
    resolveFirst({ files: [fileRow('first-stale')], hasMore: false, nextOffset: 1 })
    await firstLoad

    expect(browser.files.value.map((f) => f.id)).toEqual(['second'])
  })

  it('switching worldId resets folder scope/search and reloads from scratch', async () => {
    const calls: any[] = []
    const fetcher = makeFetcher((url: string, opts: any) => {
      calls.push([url, opts?.query])
      return Promise.resolve({ files: [], folders: [], hasMore: false, nextOffset: 0 })
    })

    const worldId = ref('6')
    const browser = useMediaBrowser(worldId, { fetcher })
    await browser.refresh()
    browser.folderScope.value = '99'
    browser.search.value = 'leftover'
    await nextTick()

    calls.length = 0
    worldId.value = '7'
    await vi.waitFor(() => expect(calls.some(([url]) => url === '/api/worlds/7/media')).toBe(true))

    expect(browser.folderScope.value).toBe('all')
    expect(browser.search.value).toBe('')
  })

  it('upload appends folderId before file when uploading into a specific folder', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/upload')) return Promise.resolve({ id: 'new-1' })
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    const file = new File(['x'], 'sword.png', { type: 'image/png' })
    await browser.upload(file, '42')

    const uploadCall = fetcher.mock.calls.find(([url]: any[]) => url.endsWith('/upload'))
    const form = uploadCall?.[1]?.body as FormData
    const keys = Array.from(form.keys())
    expect(keys.indexOf('folderId')).toBeLessThan(keys.indexOf('file'))
    expect(form.get('folderId')).toBe('42')
  })

  it('upload omits folderId entirely when the destination is Unfiled (null)', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/upload')) return Promise.resolve({ id: 'new-1' })
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    const file = new File(['x'], 'sword.png', { type: 'image/png' })
    await browser.upload(file, null)

    const uploadCall = fetcher.mock.calls.find(([url]: any[]) => url.endsWith('/upload'))
    const form = uploadCall?.[1]?.body as FormData
    expect(form.has('folderId')).toBe(false)
  })

  it('breadcrumbs walks the parent chain for the current folderScope', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/media/folders')) {
        return Promise.resolve({ folders: [
          { id: '1', parentFolderId: null, name: 'Root' },
          { id: '2', parentFolderId: '1', name: 'Child' }
        ] })
      }
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.loadFolders()
    browser.folderScope.value = '2'
    await nextTick()

    expect(browser.breadcrumbs.value.map((f) => f.name)).toEqual(['Root', 'Child'])
  })

  it('surfaces limitReached from the server, with hasMore forced false, instead of treating it as a normal empty page', async () => {
    const fetcher = makeFetcher(() => Promise.resolve({ files: [], hasMore: false, nextOffset: 99999999, limitReached: true }))

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()

    expect(browser.limitReached.value).toBe(true)
    expect(browser.hasMore.value).toBe(false)
  })

  // Production acceptance follow-up -- moving a file used to always
  // `refresh()` afterward, which replaced the whole file list and toggled
  // `loading.value` (rendered by every host as a full-screen "Loading..."
  // state) -- visually indistinguishable from a page reload. A move must
  // update ONLY the moved file's folderId in place, never re-fetch.
  it('moveFile updates the file in place and never calls refresh (no second /media request)', async () => {
    let mediaGetCalls = 0
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/move')) return Promise.resolve({ success: true })
      if (url.endsWith('/media')) { mediaGetCalls += 1; return Promise.resolve({ files: [fileRow('a', { folderId: null })], hasMore: false, nextOffset: 1 }) }
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()
    expect(mediaGetCalls).toBe(1)

    await browser.moveFile('a', '42')

    expect(mediaGetCalls).toBe(1) // unchanged -- no refetch
    expect(browser.files.value.find((f) => f.id === 'a')?.folderId).toBe('42')
  })

  it('moveFile drops the file from a folder-scoped view once it no longer belongs there', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/move')) return Promise.resolve({ success: true })
      if (url.endsWith('/media/folders')) return Promise.resolve({ folders: [{ id: '42', parentFolderId: null, name: 'Icons' }] })
      if (url.endsWith('/media')) return Promise.resolve({ files: [fileRow('a', { folderId: '42' })], hasMore: false, nextOffset: 1 })
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    browser.folderScope.value = '42'
    await browser.refresh()
    expect(browser.files.value.map((f) => f.id)).toEqual(['a'])

    await browser.moveFile('a', null)

    expect(browser.files.value.map((f) => f.id)).toEqual([])
  })

  it('moveFile keeps the file visible in the "all" scope regardless of its new folder', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/move')) return Promise.resolve({ success: true })
      if (url.endsWith('/media')) return Promise.resolve({ files: [fileRow('a', { folderId: null })], hasMore: false, nextOffset: 1 })
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()

    await browser.moveFile('a', '42')

    expect(browser.files.value.map((f) => f.id)).toEqual(['a'])
    expect(browser.files.value[0].folderId).toBe('42')
  })

  it('moveFile keeps a file visible in the Unfiled scope when moved INTO Unfiled, and drops it when moved OUT', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/move')) return Promise.resolve({ success: true })
      if (url.endsWith('/media')) return Promise.resolve({ files: [fileRow('a', { folderId: null }), fileRow('b', { folderId: null })], hasMore: false, nextOffset: 2 })
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    browser.folderScope.value = 'unfiled'
    await browser.refresh()
    expect(browser.files.value.map((f) => f.id)).toEqual(['a', 'b'])

    // Still Unfiled after the move -- stays visible, folderId updated.
    await browser.moveFile('a', null)
    expect(browser.files.value.map((f) => f.id)).toEqual(['a', 'b'])

    // No longer Unfiled -- dropped from this scoped view.
    await browser.moveFile('b', '42')
    expect(browser.files.value.map((f) => f.id)).toEqual(['a'])
  })

  it('a FAILED move leaves files.value completely untouched (no partial/optimistic update)', async () => {
    const fetcher = makeFetcher((url: string) => {
      if (url.endsWith('/move')) return Promise.reject(new Error('Could not move image.'))
      if (url.endsWith('/media')) return Promise.resolve({ files: [fileRow('a', { folderId: null })], hasMore: false, nextOffset: 1 })
      return Promise.resolve({ files: [], hasMore: false, nextOffset: 0 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()

    await expect(browser.moveFile('a', '42')).rejects.toThrow('Could not move image.')
    expect(browser.files.value[0].folderId).toBeNull()
  })

  it('a subsequent normal page clears a previously-set limitReached flag', async () => {
    let call = 0
    const fetcher = makeFetcher(() => {
      call += 1
      if (call === 1) return Promise.resolve({ files: [], hasMore: false, nextOffset: 0, limitReached: true })
      return Promise.resolve({ files: [fileRow('a')], hasMore: false, nextOffset: 1 })
    })

    const browser = useMediaBrowser(ref('6'), { fetcher })
    await browser.refresh()
    expect(browser.limitReached.value).toBe(true)

    await browser.refresh()
    expect(browser.limitReached.value).toBe(false)
  })

  // MEDIA PICKER REGRESSION -- Items/Spells "Change Image" opens blank.
  // Locks in the exact contract WorldMediaPicker.vue's own fix depends on:
  // the internal `watch(worldId, ...)` below only fires on a CHANGE, never
  // on construction, no matter what value worldId already holds. Every
  // existing caller relies on this correctly (they construct with an empty
  // worldId, then a later real change triggers the first load) -- but a
  // caller that constructs with a worldId that is ALREADY non-empty (as
  // WorldMediaPicker.vue can, when mounted pre-opened by
  // StudioEntityEditor's `autoOpenImagePicker`) gets zero automatic loads,
  // ever, with no error state to show either. This is exactly why
  // WorldMediaPicker.vue's own fix calls loadFolders()/refresh() itself,
  // once, right after construction, whenever activeWorldId is already
  // non-empty -- the same explicit-initial-load pattern
  // app/pages/worlds/[id]/media.vue's Gallery already uses. If this
  // composable's own watcher is ever changed to be `immediate`, this test
  // (and the explicit calls that work around its absence) should be
  // revisited together.
  it('constructing with an already-non-empty worldId never auto-loads -- callers must load explicitly', async () => {
    const fetcher = makeFetcher(() => Promise.resolve({ files: [], folders: [], hasMore: false, nextOffset: 0 }))
    useMediaBrowser(ref('4'), { fetcher })
    await nextTick()
    await nextTick()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
