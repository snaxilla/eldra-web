// The inspector summary's read state: a denial is "restricted", an outage is an
// honest retryable error that never erases a good summary, and a response that
// arrives after the selection moved on never reaches the new character.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useCharacterMapSummary } from '../../app/composables/useCharacterMapSummary'

const fetchMock = vi.fn()
const liveSync = vi.fn()
vi.stubGlobal('$fetch', fetchMock)
vi.stubGlobal('ref', ref)
vi.stubGlobal('useCharacterLiveSync', liveSync)

const ok = (name: string) => ({ available: true, summary: { name } })
const failure = (statusCode: number) => Object.assign(new Error(`HTTP ${statusCode}`), { statusCode })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(characterId = 'c1') {
  const view = useCharacterMapSummary(ref('w1'), ref(characterId))
  const options = liveSync.mock.calls.at(-1)![2] as { coordinator: { dispose: () => void, requestRefreshNow: () => void }, onAccessLost: () => void }
  // `import.meta.client` is a build-time constant that is false under Vitest, so
  // the first read the composable starts on the client is started here.
  options.coordinator.requestRefreshNow()
  return { view, options }
}

afterEach(() => { fetchMock.mockReset(); liveSync.mockReset() })

describe('useCharacterMapSummary', () => {
  it('starts loading, then ready with the server summary', async () => {
    fetchMock.mockResolvedValueOnce(ok('Yani'))
    const { view } = setup()
    expect(view.status.value).toBe('loading')
    await settle()
    expect(view.status.value).toBe('ready')
    expect(view.summary.value).toMatchObject({ name: 'Yani' })
    expect(fetchMock).toHaveBeenCalledWith('/api/worlds/w1/characters/c1/summary', { cache: 'no-store' })
  })

  it('a denial is restricted and keeps no mechanics', async () => {
    fetchMock.mockRejectedValueOnce(failure(404))
    const { view } = setup()
    await settle()
    expect(view.status.value).toBe('restricted')
    expect(view.summary.value).toBeNull()
  })

  it('an outage is a retryable error, not a deletion; retry recovers', async () => {
    fetchMock.mockRejectedValueOnce(failure(503)).mockResolvedValueOnce(ok('Yani'))
    const { view } = setup()
    await settle()
    expect(view.status.value).toBe('error')
    view.retry()
    await settle()
    expect(view.status.value).toBe('ready')
  })

  it('a failed refresh keeps the last good summary and says so', async () => {
    fetchMock.mockResolvedValueOnce(ok('Yani')).mockRejectedValueOnce(failure(500))
    const { view, options } = setup()
    await settle()
    options.coordinator.requestRefreshNow()
    await settle()
    expect(view.status.value).toBe('ready')
    expect(view.summary.value).toMatchObject({ name: 'Yani' })
    expect(view.refreshFailed.value).toBe(true)
  })

  it('losing access clears the summary', async () => {
    fetchMock.mockResolvedValueOnce(ok('Yani'))
    const { view, options } = setup()
    await settle()
    options.onAccessLost()
    expect(view.status.value).toBe('restricted')
    expect(view.summary.value).toBeNull()
  })

  it('a late response for a previous selection never populates it (instance disposed on switch)', async () => {
    let releaseFirst: (value: unknown) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = resolve }))
    const first = setup('c1')
    await settle()
    // The selection changes: the host unmounts the first instance (its live-sync
    // binding disposes the coordinator) and mounts one for the next character.
    first.options.coordinator.dispose()
    fetchMock.mockResolvedValueOnce(ok('Brin'))
    const second = setup('c2')
    await settle()
    releaseFirst(ok('Yani'))
    await settle()

    expect(first.view.summary.value).toBeNull()
    expect(second.view.summary.value).toMatchObject({ name: 'Brin' })
  })
})
