// Unit tests for POST /api/worlds/:id/media/folders
// (server/api/worlds/[id]/media/folders.post.ts).
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../../../../../../server/utils/authorization'

const { createFolderMock, h3Mocks } = vi.hoisted(() => ({ createFolderMock: vi.fn(), h3Mocks: { body: {} as any } }))

vi.mock('../../../../../../server/utils/media-folders', () => ({
  createFolder: createFolderMock
}))

vi.mock('h3', async () => {
  const actual = await vi.importActual<typeof import('h3')>('h3')
  return { ...actual, readBody: async () => h3Mocks.body }
})

const { default: handler } = await import('../../../../../../server/api/worlds/[id]/media/folders.post')

function adminPrincipal(worldId: string): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(worldId: string, principal: Principal | null): H3Event {
  return { context: { principal, params: { id: worldId } } } as unknown as H3Event
}

beforeEach(() => {
  createFolderMock.mockReset()
  h3Mocks.body = { name: 'Maps' }
})

describe('POST /api/worlds/:id/media/folders', () => {
  it('401s with no principal, never calling createFolder', async () => {
    await expect(handler(fakeEvent('6', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(createFolderMock).not.toHaveBeenCalled()
  })

  it('403s without world.entity.edit', async () => {
    const noCapability: Principal = { accountId: 'p1', platformCapabilities: new Set(), worldCapabilities: new Map([['6', new Set(['world.read'])]]), accountLookupKeys: [] }
    await expect(handler(fakeEvent('6', noCapability))).rejects.toMatchObject({ statusCode: 403 })
    expect(createFolderMock).not.toHaveBeenCalled()
  })

  it('creates a top-level folder and forwards name/parentFolderId', async () => {
    h3Mocks.body = { name: 'Maps', parentFolderId: 'parent-1' }
    createFolderMock.mockResolvedValue({ id: 'f1', worldId: '6', parentFolderId: 'parent-1', name: 'Maps', createdAt: null })

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(createFolderMock).toHaveBeenCalledWith('6', { name: 'Maps', parentFolderId: 'parent-1' })
    expect(result).toEqual({ worldId: '6', folder: { id: 'f1', parentFolderId: 'parent-1', name: 'Maps' } })
  })

  it('forwards null, not undefined, when no parentFolderId is sent', async () => {
    h3Mocks.body = { name: 'Maps' }
    createFolderMock.mockResolvedValue({ id: 'f1', worldId: '6', parentFolderId: null, name: 'Maps', createdAt: null })

    await handler(fakeEvent('6', adminPrincipal('6')))

    expect(createFolderMock).toHaveBeenCalledWith('6', { name: 'Maps', parentFolderId: null })
  })

  it('propagates a validation error (e.g. duplicate name) from createFolder unchanged', async () => {
    createFolderMock.mockRejectedValue(Object.assign(new Error('A folder named "Maps" already exists here.'), { statusCode: 409 }))
    await expect(handler(fakeEvent('6', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 409 })
  })
})
