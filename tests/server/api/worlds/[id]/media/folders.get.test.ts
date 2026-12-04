// Unit tests for GET /api/worlds/:id/media/folders
// (server/api/worlds/[id]/media/folders.get.ts).
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../../../../../../server/utils/authorization'

const { listFoldersMock } = vi.hoisted(() => ({ listFoldersMock: vi.fn() }))

vi.mock('../../../../../../server/utils/media-folders', () => ({
  listFolders: listFoldersMock
}))

const { default: handler } = await import('../../../../../../server/api/worlds/[id]/media/folders.get')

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
  listFoldersMock.mockReset().mockResolvedValue([])
})

describe('GET /api/worlds/:id/media/folders', () => {
  it('401s with no principal', async () => {
    await expect(handler(fakeEvent('6', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(listFoldersMock).not.toHaveBeenCalled()
  })

  it('403s without world.entity.edit', async () => {
    const noCapability: Principal = { accountId: 'p1', platformCapabilities: new Set(), worldCapabilities: new Map([['6', new Set(['world.read'])]]), accountLookupKeys: [] }
    await expect(handler(fakeEvent('6', noCapability))).rejects.toMatchObject({ statusCode: 403 })
    expect(listFoldersMock).not.toHaveBeenCalled()
  })

  it('returns the client-facing shape, never an internal createdAt/worldId per folder', async () => {
    listFoldersMock.mockResolvedValue([
      { id: 'f1', worldId: '6', parentFolderId: null, name: 'Maps', createdAt: '2026-01-01T00:00:00Z' }
    ])

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(listFoldersMock).toHaveBeenCalledWith('6')
    expect(result).toEqual({ worldId: '6', folders: [{ id: 'f1', parentFolderId: null, name: 'Maps' }] })
  })
})
