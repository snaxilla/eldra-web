// Unit tests for GET /api/worlds/:id/media/:fileId/usage
// (server/api/worlds/[id]/media/[fileId]/usage.get.ts).
//
// Media Gallery Usage Indicators pass -- the on-demand single-file usage
// detail endpoint. Exists so a Gallery card's "Usage details" disclosure
// (or a "Usage unknown" retry) can re-run a FRESH check rather than
// trusting the listing's own snapshot. Mocks server/utils/media-usage.ts
// directly -- its own per-surface behavior is covered exhaustively in
// tests/server/utils/media-usage.test.ts; this file is about THIS
// route's own orchestration (capability gate, world-ownership gate,
// response shaping).
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../../../../../../server/utils/authorization'

const { checkFileUsageMock, verifyFileBelongsToWorldMock } = vi.hoisted(() => ({
  checkFileUsageMock: vi.fn(),
  verifyFileBelongsToWorldMock: vi.fn()
}))

// Unified Gallery Pass 1 -- withUsageScanAdmission/UsageScanBusyError are
// kept REAL (via importOriginal) rather than stubbed, so this file's own
// busy-state test below exercises the genuine admission gate this route
// now calls through, not a mock standing in for it.
vi.mock('../../../../../../../server/utils/media-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../../../server/utils/media-usage')>()
  return {
    ...actual,
    checkFileUsage: checkFileUsageMock,
    verifyFileBelongsToWorld: verifyFileBelongsToWorldMock
  }
})

const handlerModule = await import('../../../../../../../server/api/worlds/[id]/media/[fileId]/usage.get')
const handler = handlerModule.default

function adminPrincipal(worldId: string): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.read', 'world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(worldId: string, fileId: string, principal: Principal | null): H3Event {
  return {
    context: { principal, params: { id: worldId, fileId } },
    path: `/api/worlds/${worldId}/media/${fileId}/usage`
  } as unknown as H3Event
}

beforeEach(() => {
  checkFileUsageMock.mockReset()
  verifyFileBelongsToWorldMock.mockReset()
  verifyFileBelongsToWorldMock.mockResolvedValue(true)
  checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
})

describe('GET /api/worlds/:id/media/:fileId/usage', () => {
  it('fails with 401 when no principal is present', async () => {
    await expect(handler(fakeEvent('6', 'file-1', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })

  it('fails with 403 for a Principal lacking world.entity.edit', async () => {
    const reader: Principal = {
      accountId: 'reader-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['6', new Set(['world.read'])]]),
      accountLookupKeys: []
    }

    await expect(handler(fakeEvent('6', 'file-1', reader))).rejects.toMatchObject({ statusCode: 403 })
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })

  it('404s, and never runs the usage check, when the file does not belong to this World', async () => {
    verifyFileBelongsToWorldMock.mockResolvedValue(false)

    await expect(handler(fakeEvent('6', 'file-1', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 404 })
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })

  it('returns a fresh usage result, re-running the shared check rather than any cached value', async () => {
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Hero', protected: false }]
    })

    const result = await handler(fakeEvent('6', 'file-1', adminPrincipal('6')))

    expect(checkFileUsageMock).toHaveBeenCalledWith('6', 'file-1', expect.anything())
    expect(result).toEqual({
      worldId: '6',
      fileId: 'file-1',
      usage: {
        status: 'in-use',
        places: [{ surface: 'entity-image', label: 'Entity image: Hero', protected: false }]
      }
    })
  })

  it('passes through a history-only status and each place\'s current/history kind', async () => {
    checkFileUsageMock.mockResolvedValue({
      status: 'history-only',
      places: [{ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 2 saved revisions', protected: true, kind: 'history' }]
    })

    const result = await handler(fakeEvent('6', 'file-1', adminPrincipal('6')))

    expect(result).toEqual({
      worldId: '6',
      fileId: 'file-1',
      usage: {
        status: 'history-only',
        places: [{ surface: 'content-workspace-history', label: 'Referenced by 2 saved revisions', protected: true, kind: 'history' }]
      }
    })
  })

  it('never includes an internal recordId in the response', async () => {
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Hero', protected: false }]
    })

    const result = await handler(fakeEvent('6', 'file-1', adminPrincipal('6')))

    for (const place of result.usage.places) {
      expect(place).not.toHaveProperty('recordId')
    }
  })

  // Unified Gallery Pass 1 -- this on-demand detail/retry call shares the
  // same process-local admission bound as the batch-listing endpoint
  // (server/utils/media-usage.ts's own withUsageScanAdmission). A stuck
  // checkFileUsage call must surface as a controlled 503, never silently
  // resolve as "no references found."
  it('surfaces the admission bound\'s busy state as a 503, never as a resolved usage status, and recovers once slots free', async () => {
    const { MAX_CONCURRENT_USAGE_SCANS } = await import('../../../../../../../server/utils/media-usage')

    const resolvers: Array<(value: any) => void> = []
    checkFileUsageMock.mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve) }))

    const blockers = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, (_unused, i) =>
      handler(fakeEvent('6', `blocker-${i}`, adminPrincipal('6')))
    )

    // Let each blocker's synchronous-until-the-admission-check path run,
    // occupying every slot, before testing the overflow case.
    await Promise.resolve()

    await expect(handler(fakeEvent('6', 'file-overflow', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 503 })

    // Release every blocker so no slot remains held past this test.
    resolvers.forEach((resolve) => resolve({ status: 'none', places: [] }))
    await Promise.all(blockers)

    checkFileUsageMock.mockResolvedValueOnce({ status: 'none', places: [] })
    await expect(handler(fakeEvent('6', 'file-recovered', adminPrincipal('6')))).resolves.toMatchObject({
      usage: { status: 'none', places: [] }
    })
  })
})
