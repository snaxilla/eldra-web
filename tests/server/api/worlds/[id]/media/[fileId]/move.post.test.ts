// Unit tests for POST /api/worlds/:id/media/:fileId/move
// (server/api/worlds/[id]/media/[fileId]/move.post.ts).
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../../../../../../../server/utils/authorization'

const { verifyFileBelongsToWorldMock, moveFileToFolderMock, h3Mocks } = vi.hoisted(() => ({
  verifyFileBelongsToWorldMock: vi.fn(),
  moveFileToFolderMock: vi.fn(),
  h3Mocks: { body: {} as any }
}))

vi.mock('../../../../../../../server/utils/media-usage', () => ({
  verifyFileBelongsToWorld: verifyFileBelongsToWorldMock
}))

vi.mock('../../../../../../../server/utils/media-folders', () => ({
  moveFileToFolder: moveFileToFolderMock
}))

vi.mock('h3', async () => {
  const actual = await vi.importActual<typeof import('h3')>('h3')
  return { ...actual, readBody: async () => h3Mocks.body }
})

const { default: handler } = await import('../../../../../../../server/api/worlds/[id]/media/[fileId]/move.post')

function adminPrincipal(worldId: string): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(worldId: string, fileId: string, principal: Principal | null): H3Event {
  return { context: { principal, params: { id: worldId, fileId } } } as unknown as H3Event
}

beforeEach(() => {
  verifyFileBelongsToWorldMock.mockReset().mockResolvedValue(true)
  moveFileToFolderMock.mockReset().mockResolvedValue(undefined)
  h3Mocks.body = { folderId: 'f1' }
})

describe('POST /api/worlds/:id/media/:fileId/move', () => {
  it('401s with no principal', async () => {
    await expect(handler(fakeEvent('6', 'file-1', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(moveFileToFolderMock).not.toHaveBeenCalled()
  })

  it('403s without world.entity.edit', async () => {
    const noCapability: Principal = { accountId: 'p1', platformCapabilities: new Set(), worldCapabilities: new Map([['6', new Set(['world.read'])]]), accountLookupKeys: [] }
    await expect(handler(fakeEvent('6', 'file-1', noCapability))).rejects.toMatchObject({ statusCode: 403 })
    expect(moveFileToFolderMock).not.toHaveBeenCalled()
  })

  it('404s, and never calls moveFileToFolder, when the file does not belong to this World', async () => {
    verifyFileBelongsToWorldMock.mockResolvedValue(false)
    await expect(handler(fakeEvent('6', 'file-1', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 404 })
    expect(moveFileToFolderMock).not.toHaveBeenCalled()
  })

  it('moves the file into the requested folder, preserving the file id', async () => {
    const result = await handler(fakeEvent('6', 'file-1', adminPrincipal('6')))

    expect(moveFileToFolderMock).toHaveBeenCalledWith('6', 'file-1', 'f1')
    expect(result).toEqual({ success: true, id: 'file-1', folderId: 'f1' })
  })

  it('moves the file back to Unfiled when folderId is null/omitted', async () => {
    h3Mocks.body = { folderId: null }

    const result = await handler(fakeEvent('6', 'file-1', adminPrincipal('6')))

    expect(moveFileToFolderMock).toHaveBeenCalledWith('6', 'file-1', null)
    expect(result).toEqual({ success: true, id: 'file-1', folderId: null })
  })

  it('propagates a 404 from moveFileToFolder when the destination folder does not belong to this World', async () => {
    moveFileToFolderMock.mockRejectedValue(Object.assign(new Error('Destination folder not found in this world.'), { statusCode: 404 }))
    await expect(handler(fakeEvent('6', 'file-1', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 404 })
  })
})
