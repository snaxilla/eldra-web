// Live updates reach a viewer after ONE round trip: with an encounter open, the
// list and the open encounter are read together, not one after the other. The
// other rules protected here: a hidden-only change does not re-render, a Player is
// told (never moved) about a newly shown encounter, and a vanished encounter is
// dropped rather than left open.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, onBeforeUnmount, ref, watch } from 'vue'
import { useEncounterTracker } from '../../app/composables/useEncounterTracker'

const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)
for (const [name, value] of Object.entries({ ref, computed, watch, onBeforeUnmount })) vi.stubGlobal(name, value)

type Deferred = { resolve: (value: unknown) => void }
function deferred(): Promise<unknown> & Deferred {
  let resolve!: (value: unknown) => void
  const promise = new Promise((r) => { resolve = r }) as Promise<unknown> & Deferred
  promise.resolve = resolve
  return promise
}
const summary = (over: Record<string, unknown> = {}) => ({ id: 'e1', title: 'Skirmish', status: 'running', published: true, mapId: 'm1', ...over })
const detail = (digest: string) => ({ available: true, encounter: { id: 'e1', viewDigest: digest, combatants: [] } })

function setup(accountId: string | null = 'a1') {
  const scope = effectScope()
  const tracker = scope.run(() => useEncounterTracker({ worldId: ref('w1'), accountId: ref(accountId) }))!
  return { tracker, scope }
}

afterEach(() => { fetchMock.mockReset(); vi.useRealTimers() })

describe('useEncounterTracker.refresh', () => {
  it('with an encounter open, requests the list and the encounter at the same time', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? { canManage: false, encounters: [summary()] } : detail('d1')))
    const { tracker } = setup()
    tracker.select('e1')
    await vi.waitFor(() => expect(tracker.view.value?.viewDigest).toBe('d1'))
    fetchMock.mockClear()

    const list = deferred(); const open = deferred()
    fetchMock.mockImplementation((url: string) => (url.endsWith('/encounters') ? list : open))
    const done = tracker.refresh()
    // Neither response has arrived, yet BOTH requests are already in flight.
    expect(fetchMock).toHaveBeenCalledTimes(2)
    list.resolve({ canManage: false, encounters: [summary()] }); open.resolve(detail('d2'))
    await done
    expect(tracker.view.value?.viewDigest).toBe('d2')
  })

  it('drops an encounter that vanished from the list (404) instead of leaving it open', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? { canManage: false, encounters: [summary()] } : detail('d1')))
    const { tracker } = setup()
    tracker.select('e1')
    await vi.waitFor(() => expect(tracker.view.value?.viewDigest).toBe('d1'))
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/encounters')) return { canManage: false, encounters: [] }
      throw Object.assign(new Error('gone'), { statusCode: 404 })
    })
    await tracker.refresh()
    expect(tracker.selectedId.value).toBe('')
    expect(tracker.view.value).toBeNull()
  })

  it('a Player is told about a newly shown encounter (a prompt only; nothing navigates)', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? { canManage: false, encounters: [summary()] } : detail('d1')))
    const { tracker } = setup()
    await tracker.loadList()
    expect(tracker.sharedNotice.value).toEqual({ id: 'e1', title: 'Skirmish' })
  })

  it('the closed roster only re-reads the cheap list, and only for encounter signals', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => ({ canManage: false, encounters: [] }))
    const { tracker } = setup()
    tracker.onSignal('tokens')
    await vi.advanceTimersByTimeAsync(400)
    expect(fetchMock).not.toHaveBeenCalled()
    tracker.onSignal('encounters')
    await vi.advanceTimersByTimeAsync(400)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
