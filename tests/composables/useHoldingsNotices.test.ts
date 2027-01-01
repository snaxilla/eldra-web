import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const toast = { add: vi.fn() }
const navigate = vi.fn()
const fetchNotice = vi.fn()

beforeEach(() => {
  vi.resetModules()
  toast.add.mockReset()
  navigate.mockReset()
  fetchNotice.mockReset()
  vi.stubGlobal('useToast', () => toast)
  vi.stubGlobal('useNuxtApp', () => ({ runWithContext: (fn: () => unknown) => fn() }))
  vi.stubGlobal('navigateTo', navigate)
  vi.stubGlobal('$fetch', fetchNotice)
})
afterEach(() => vi.unstubAllGlobals())

const notice = (id: number) => ({ id, message: `GM granted Bobbert Jr ${id} gp.`, openUrl: '/worlds/1/characters/11/sheet' })

describe('useHoldingsNotices', () => {
  it('shows a notice once as a toast, with text only, and never navigates by itself', async () => {
    const { useHoldingsNotices } = await import('../../app/composables/useHoldingsNotices')
    const notices = useHoldingsNotices()
    fetchNotice.mockResolvedValue(notice(7))
    await notices.handle('1', JSON.stringify({ type: 'notice', id: 7 }))
    expect(fetchNotice).toHaveBeenCalledWith('/api/worlds/1/notices/7')
    expect(toast.add).toHaveBeenCalledTimes(1)
    const shown = toast.add.mock.calls[0]![0]
    expect(shown.description).toBe('GM granted Bobbert Jr 7 gp.')
    expect(navigate).not.toHaveBeenCalled()
    shown.actions[0].onClick()
    expect(navigate).toHaveBeenCalledWith('/worlds/1/characters/11/sheet')
  })

  it('the same notice announced again (a retried grant) is not shown twice; a distinct one is', async () => {
    const { useHoldingsNotices } = await import('../../app/composables/useHoldingsNotices')
    const notices = useHoldingsNotices()
    fetchNotice.mockImplementation(async (url: string) => notice(Number(url.split('/').pop())))
    await Promise.all([notices.handle('1', '{"id":7}'), notices.handle('1', '{"id":7}')])
    await notices.handle('1', '{"id":7}')
    expect(toast.add).toHaveBeenCalledTimes(1)
    await notices.handle('1', '{"id":8}')
    expect(toast.add).toHaveBeenCalledTimes(2)
  })

  it('ignores malformed pointers and shows nothing for a notice this viewer may not read', async () => {
    const { useHoldingsNotices } = await import('../../app/composables/useHoldingsNotices')
    const notices = useHoldingsNotices()
    await notices.handle('1', 'not json')
    await notices.handle('1', '{"id":"x"}')
    fetchNotice.mockRejectedValueOnce({ statusCode: 404 })
    await notices.handle('1', '{"id":9}')
    expect(toast.add).not.toHaveBeenCalled()
    // A 404 is not remembered as "shown": a later, authorised announcement still appears.
    fetchNotice.mockResolvedValueOnce(notice(9))
    await notices.handle('1', '{"id":9}')
    expect(toast.add).toHaveBeenCalledTimes(1)
  })
})
