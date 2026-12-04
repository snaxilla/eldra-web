// Unit tests for PATCH /api/worlds/:id/media/folders/:folderId
// (server/api/worlds/[id]/media/folders/[folderId].patch.ts).
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../../../../../../../server/utils/authorization'

const { renameFolderMock, h3Mocks } = vi.hoisted(() => ({ renameFolderMock: vi.fn(), h3Mocks: { body: {} as any } }))

vi.mock('../../../../../../../server/utils/media-folders', () => ({
  renameFolder: renameFolderMock
}))

vi.mock('h3', async () => {
  const actual = await vi.importActual<typeof import('h3')>('h3')
  return { ...actual, readBody: async () => h3Mocks.body }
})

const { default: handler } = await import('../../../../../../../server/api/worlds/[id]/media/folders/[folderId].patch')

function adminPrincipal(worldId: string): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(worldId: string, folderId: string, principal: Principal | null): H3Event {
  return { context: { principal, params: { id: worldId, folderId } } } as unknown as H3Event
}

beforeEach(() => {
  renameFolderMock.mockReset()
  h3Mocks.body = { name: 'New Name' }
})

describe('PATCH /api/worlds/:id/media/folders/:folderId', () => {
  it('401s with no principal', async () => {
    await expect(handler(fakeEvent('6', 'f1', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(renameFolderMock).not.toHaveBeenCalled()
  })

  it('403s without world.entity.edit', async () => {
    const noCapability: Principal = { accountId: 'p1', platformCapabilities: new Set(), worldCapabilities: new Map([['6', new Set(['world.read'])]]), accountLookupKeys: [] }
    await expect(handler(fakeEvent('6', 'f1', noCapability))).rejects.toMatchObject({ statusCode: 403 })
    expect(renameFolderMock).not.toHaveBeenCalled()
  })

  it('renames and returns the updated folder', async () => {
    renameFolderMock.mockResolvedValue({ id: 'f1', worldId: '6', parentFolderId: null, name: 'New Name', createdAt: null })

    const result = await handler(fakeEvent('6', 'f1', adminPrincipal('6')))

    expect(renameFolderMock).toHaveBeenCalledWith('6', 'f1', 'New Name')
    expect(result).toEqual({ worldId: '6', folder: { id: 'f1', parentFolderId: null, name: 'New Name' } })
  })

  it('propagates a 404 from renameFolder (cross-World or missing folder) unchanged', async () => {
    renameFolderMock.mockRejectedValue(Object.assign(new Error('Folder not found in this world.'), { statusCode: 404 }))
    await expect(handler(fakeEvent('6', 'f1', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 404 })
  })
})
