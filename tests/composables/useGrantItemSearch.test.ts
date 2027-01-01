// useGrantItemSearch: explicit states and "newest query wins". Vue's reactivity
// is real; only the Nuxt auto-imports the composable relies on are provided.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function load() {
  return (await import('../../app/composables/useWorldGrants')).useGrantItemSearch
}
const option = (title: string) => ({ id: title, title })
async function type(search: { query: { value: string } }, value: string) {
  search.query.value = value
  await nextTick()
  await vi.advanceTimersByTimeAsync(250)
}

describe('useGrantItemSearch', () => {
  it('finds results, distinguishes empty, and reports a failure instead of "no results"', async () => {
    const useGrantItemSearch = await load()
    const searchItems = vi.fn()
      .mockResolvedValueOnce([option('Longsword'), option('Longbow')])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce({ data: { statusMessage: 'Catalogue offline' } })
    const search = useGrantItemSearch({ searchItems }, ref('v2'))

    await type(search, 'Long')
    expect(search.status.value).toBe('ready')
    expect(search.results.value.map(item => item.title)).toEqual(['Longsword', 'Longbow'])
    expect(searchItems).toHaveBeenLastCalledWith('Long', 'v2')

    await type(search, 'Zzz')
    expect(search.status.value).toBe('empty')

    await type(search, 'Longs')
    expect(search.status.value).toBe('error')
    expect(search.errorMessage.value).toBe('Catalogue offline')
    expect(search.results.value).toEqual([])
  })

  it('a slow older answer never replaces a newer one', async () => {
    const useGrantItemSearch = await load()
    let releaseOld: (items: Array<{ id: string, title: string }>) => void = () => {}
    const searchItems = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve }))
      .mockResolvedValueOnce([option('Longsword')])
    const search = useGrantItemSearch({ searchItems }, ref('v2'))

    await type(search, 'Lo')
    await type(search, 'Long')
    expect(search.results.value.map(item => item.title)).toEqual(['Longsword'])
    releaseOld([option('Lockpicks')])
    await vi.advanceTimersByTimeAsync(0)
    expect(search.results.value.map(item => item.title)).toEqual(['Longsword'])
    expect(search.status.value).toBe('ready')
  })

  it('waits for the inventory model instead of searching the wrong catalogue', async () => {
    const useGrantItemSearch = await load()
    const model = ref<'legacy' | 'v2' | null>(null)
    const searchItems = vi.fn().mockResolvedValue([option('Longsword')])
    const search = useGrantItemSearch({ searchItems }, model)

    await type(search, 'Long')
    expect(searchItems).not.toHaveBeenCalled()
    expect(search.status.value).toBe('loading')

    model.value = 'v2'
    await nextTick()
    await vi.advanceTimersByTimeAsync(250)
    expect(searchItems).toHaveBeenCalledWith('Long', 'v2')
    expect(search.status.value).toBe('ready')
  })

  it('picking an item selects it without searching again', async () => {
    const useGrantItemSearch = await load()
    const searchItems = vi.fn().mockResolvedValue([option('Longsword')])
    const search = useGrantItemSearch({ searchItems }, ref('v2'))
    await type(search, 'Long')
    search.pick(search.results.value[0]!)
    await nextTick()
    await vi.advanceTimersByTimeAsync(300)
    expect(searchItems).toHaveBeenCalledTimes(1)
    expect(search.selected.value?.title).toBe('Longsword')
    expect(search.results.value).toEqual([])
  })
})
