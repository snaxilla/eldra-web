// Unit tests for DELETE /api/worlds/:id/media/:fileId
// (server/api/worlds/[id]/media/[fileId]/index.delete.ts).
//
// Media Gallery Usage Indicators pass -- this route no longer has its
// own private usage-check logic; it now calls the shared
// server/utils/media-usage.ts (checkFileUsage/verifyFileBelongsToWorld),
// mocked here directly so these tests exercise only this route's own
// orchestration (world-ownership gate -> fresh usage check -> delete ->
// thumbnail cache cleanup), not media-usage.ts's own per-surface
// behavior (covered exhaustively in tests/server/utils/media-usage.test.ts).
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../../../../../../server/utils/authorization'

const { directusServiceRequestMock, clearCachedThumbnailMock, checkFileUsageMock, verifyFileBelongsToWorldMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  clearCachedThumbnailMock: vi.fn(),
  checkFileUsageMock: vi.fn(),
  verifyFileBelongsToWorldMock: vi.fn()
}))

vi.mock('../../../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

vi.mock('../../../../../../../server/utils/media-thumbnails', () => ({
  clearCachedThumbnail: clearCachedThumbnailMock
}))

vi.mock('../../../../../../../server/utils/media-usage', () => ({
  checkFileUsage: checkFileUsageMock,
  verifyFileBelongsToWorld: verifyFileBelongsToWorldMock
}))

const handlerModule = await import('../../../../../../../server/api/worlds/[id]/media/[fileId]/index.delete')
const handler = handlerModule.default

function adminPrincipal(worldId: string): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(worldId: string, fileId: string, principal: Principal | null): H3Event {
  return {
    context: { principal, params: { id: worldId, fileId } },
    path: `/api/worlds/${worldId}/media/${fileId}`
  } as unknown as H3Event
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  clearCachedThumbnailMock.mockReset()
  checkFileUsageMock.mockReset()
  verifyFileBelongsToWorldMock.mockReset()

  verifyFileBelongsToWorldMock.mockResolvedValue(true)
  checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })
  directusServiceRequestMock.mockResolvedValue({ data: { id: 'file-123' } })
})

describe('DELETE /api/worlds/:id/media/:fileId -- world-ownership validation', () => {
  it('404s, and never checks usage or deletes, when the file does not belong to this World', async () => {
    verifyFileBelongsToWorldMock.mockResolvedValue(false)

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 404 })

    expect(checkFileUsageMock).not.toHaveBeenCalled()
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('proceeds to the usage check once world-ownership is confirmed', async () => {
    await handler(fakeEvent('6', 'file-123', adminPrincipal('6')))

    expect(verifyFileBelongsToWorldMock).toHaveBeenCalledWith('6', 'file-123')
    expect(checkFileUsageMock).toHaveBeenCalledWith('6', 'file-123', expect.anything())
  })
})

describe('DELETE /api/worlds/:id/media/:fileId -- usage-gated deletion', () => {
  it('deletes and clears the cached thumbnail when usage is none', async () => {
    checkFileUsageMock.mockResolvedValue({ status: 'none', places: [] })

    const result = await handler(fakeEvent('6', 'file-123', adminPrincipal('6')))

    expect(result).toEqual({ success: true, id: 'file-123' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).toHaveBeenCalledWith('file-123')
  })

  it('blocks with 409 and never deletes when usage is in-use, listing the place labels', async () => {
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Hero', protected: false }]
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('Entity image: Hero')
    })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('blocks with 409 and a distinct message, never deletes, when usage is unknown (fail-closed, not fail-open)', async () => {
    checkFileUsageMock.mockResolvedValue({ status: 'unknown', places: [] })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining("Could not fully verify")
    })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('never clears the thumbnail cache when the caller lacks world.entity.edit', async () => {
    const noCapabilityPrincipal: Principal = {
      accountId: 'player-1',
      platformCapabilities: new Set(),
      worldCapabilities: new Map([['6', new Set(['world.read'])]]),
      accountLookupKeys: []
    }

    await expect(handler(fakeEvent('6', 'file-123', noCapabilityPrincipal))).rejects.toMatchObject({ statusCode: 403 })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
    expect(verifyFileBelongsToWorldMock).not.toHaveBeenCalled()
    expect(checkFileUsageMock).not.toHaveBeenCalled()
  })
})
