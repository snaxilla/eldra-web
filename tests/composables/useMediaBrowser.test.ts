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
})
