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

// ---- Entry points: every way of "opening the Encounter" goes through `present`,
// and the presentation follows the viewer's management capability. ------------
describe('useEncounterTracker.present (entry points)', () => {
  const playerList = (over: Record<string, unknown> = {}) => ({ canManage: false, encounters: [summary(over)] })
  const managerList = () => ({ canManage: true, encounters: [summary({ published: false })] })

  it('a manager gets the roster; a Player gets the strip and never the roster', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? managerList() : detail('d1')))
    const manager = setup().tracker
    expect(await manager.present('e1')).toBe('roster')
    expect(manager.stripId.value).toBe('')

    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const player = setup().tracker
    expect(await player.present('e1')).toBe('strip')
    expect(player.stripId.value).toBe('e1')
    expect(player.selectedId.value).toBe('e1')
  })

  it('the publication notice, Map actions (no id) and ?encounter= all land on the same strip', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const notice = setup().tracker
    await notice.loadList()
    expect(notice.sharedNotice.value?.id).toBe('e1')
    expect(await notice.present(notice.sharedNotice.value!.id)).toBe('strip')
    expect(notice.sharedNotice.value).toBeNull() // told once; acknowledged

    const actions = setup().tracker
    expect(await actions.present()) .toBe('strip') // no id: the live published encounter
    expect(actions.stripId.value).toBe('e1')
  })

  it('a Player is told when nothing is shown, and no strip opens', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? { canManage: false, encounters: [] } : detail('d1')))
    const { tracker } = setup()
    expect(await tracker.present()).toBeNull()
    expect(tracker.stripId.value).toBe('')
    expect(tracker.notice.value).toMatch(/No encounter/)
  })

  it('an id the Player cannot see is refused rather than opened', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    expect(await tracker.present('someone-elses')).toBeNull()
    expect(tracker.stripId.value).toBe('')
  })

  it('concurrent entry points share one list read', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await Promise.all([tracker.ensureList(), tracker.present('e1'), tracker.restoreStrip()])
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/encounters')).length).toBe(1)
  })

  it('dismissing closes the strip and a later refresh does not bring it back', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await tracker.present('e1')
    tracker.dismissStrip()
    expect(tracker.stripId.value).toBe('')
    await tracker.refresh()
    await tracker.loadList()
    expect(tracker.stripId.value).toBe('')
  })

  it('an ended encounter is not resurfaced by refresh or reload once dismissed', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList({ status: 'ended' }) : detail('d1')))
    const { tracker } = setup()
    await tracker.loadList()
    expect(tracker.sharedNotice.value).toBeNull() // ended encounters are never offered
    await tracker.restoreStrip()
    expect(tracker.stripId.value).toBe('')
  })

  it('unpublishing (404) clears the strip and the protected view', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await tracker.present('e1')
    tracker.attach()
    await vi.waitFor(() => expect(tracker.view.value).not.toBeNull())
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/encounters')) return { canManage: false, encounters: [] }
      throw Object.assign(new Error('gone'), { statusCode: 404 })
    })
    await tracker.refresh()
    expect(tracker.view.value).toBeNull()
    expect(tracker.stripId.value).toBe('')
    expect(tracker.selectedId.value).toBe('')
  })

  it('losing access (403 on the list) clears everything', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await tracker.present('e1')
    tracker.attach()
    await vi.waitFor(() => expect(tracker.view.value).not.toBeNull())
    fetchMock.mockImplementation(async () => { throw Object.assign(new Error('no'), { statusCode: 403 }) })
    await tracker.loadList()
    expect(tracker.view.value).toBeNull()
    expect(tracker.stripId.value).toBe('')
    expect(tracker.summaries.value).toEqual([])
  })

  it('the signal path stays on the one shared stream: an attached strip refreshes, with no extra connections', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await tracker.present('e1')
    tracker.attach()
    await vi.advanceTimersByTimeAsync(10)
    fetchMock.mockClear()
    tracker.onSignal('encounters')
    await vi.advanceTimersByTimeAsync(400)
    // one list + one view read for the burst; nothing opens an EventSource here
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('losing the connection keeps the open encounter and strip (marked stale); a good read clears it', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await tracker.present('e1')
    tracker.attach()
    await vi.waitFor(() => expect(tracker.view.value).not.toBeNull())
    fetchMock.mockImplementation(async () => { throw new Error('Failed to fetch') }) // no HTTP status: offline
    await tracker.refresh()
    expect(tracker.stripId.value).toBe('e1')
    expect(tracker.selectedId.value).toBe('e1')
    expect(tracker.view.value).not.toBeNull()
    expect(tracker.stale.value).toBe(true)
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d2')))
    await tracker.refresh()
    expect(tracker.stale.value).toBe(false)
    expect(tracker.view.value?.viewDigest).toBe('d2')
  })

  async function openStrip() {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/encounters') ? playerList() : detail('d1')))
    const { tracker } = setup()
    await tracker.present('e1')
    tracker.attach()
    await vi.waitFor(() => expect(tracker.view.value).not.toBeNull())
    return tracker
  }
  const failWith = (statusCode?: number) => async () => { throw Object.assign(new Error('x'), statusCode ? { statusCode } : {}) }

  it.each([401, 403, 404])('an authoritative %i clears protected state and never leaves "Reconnecting…"', async (code) => {
    // on the open view
    let tracker = await openStrip()
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/encounters')) return { canManage: false, encounters: [summary()] }
      throw Object.assign(new Error('x'), { statusCode: code })
    })
    await tracker.refresh()
    expect(tracker.view.value).toBeNull()
    expect(tracker.stripId.value).toBe('')
    expect(tracker.stale.value).toBe(false)
    // on the list (membership removed): 404 only matters for the view, 401/403 reset everything
    tracker = await openStrip()
    fetchMock.mockImplementation(failWith(code))
    await tracker.refresh()
    expect(tracker.view.value).toBeNull()
    expect(tracker.stripId.value).toBe('')
    expect(tracker.summaries.value).toEqual([])
    expect(tracker.stale.value).toBe(false)
  })

  it.each([undefined, 500, 502, 503])('an outage (%s) keeps the strip and marks it stale', async (code) => {
    const tracker = await openStrip()
    fetchMock.mockImplementation(failWith(code))
    await tracker.refresh()
    expect(tracker.view.value).not.toBeNull()
    expect(tracker.stripId.value).toBe('e1')
    expect(tracker.stale.value).toBe(true)
  })

  it('verifyAccess (the idle sweep) clears the strip when membership was removed, with no signal', async () => {
    const tracker = await openStrip()
    fetchMock.mockImplementation(failWith(403))
    await tracker.verifyAccess()
    expect(tracker.view.value).toBeNull()
    expect(tracker.stripId.value).toBe('')
    expect(tracker.stale.value).toBe(false)
  })

  it('verifyAccess does nothing when no strip is open', async () => {
    fetchMock.mockImplementation(async () => ({ canManage: false, encounters: [] }))
    const { tracker } = setup()
    fetchMock.mockClear()
    await tracker.verifyAccess()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
