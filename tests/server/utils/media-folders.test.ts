// Unit tests for server/utils/media-folders.ts -- Unified Gallery Pass 2
// (folders): list/create/rename, cross-World rejection, name/depth
// validation, and moving a file to a folder or back to Unfiled.
//
// Mocks `directusServiceRequest` directly, matching this repo's own
// established convention for server/utils modules built on it (see
// tests/server/utils/media-usage.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { directusServiceRequestMock } = vi.hoisted(() => ({ directusServiceRequestMock: vi.fn() }))
vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: directusServiceRequestMock }))

const {
  listFolders,
  createFolder,
  renameFolder,
  moveFileToFolder,
  folderBelongsToWorld,
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_NAME_LENGTH
} = await import('../../../server/utils/media-folders')

const WORLD_ID = '6'
const OTHER_WORLD_ID = '999'

type Row = { id: string; world_id: string; parent_folder_id: string | null; name: string; created_at?: string | null }

function row(id: string, worldId: string, parentFolderId: string | null, name: string): Row {
  return { id, world_id: worldId, parent_folder_id: parentFolderId, name, created_at: '2026-01-01T00:00:00Z' }
}

// Routes every call by path -- /items/media_folders (list, create),
// /items/media_folders/:id (single-row get, rename), /files/:id (move).
function mockDirectus({
  folders = [] as Row[],
  getFolder = null as Row | null | ((id: string) => Row | null),
  onCreate,
  onPatch,
  onFileMove
}: {
  folders?: Row[]
  getFolder?: Row | null | ((id: string) => Row | null)
  onCreate?: (body: any) => Row
  onPatch?: (id: string, body: any) => Row
  onFileMove?: (id: string, body: any) => void
}) {
  directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
    if (path === '/items/media_folders' && (options?.method === undefined || options?.method === 'GET')) {
      return { data: folders }
    }
    if (path === '/items/media_folders' && options?.method === 'POST') {
      const created = onCreate ? onCreate(options.body) : row('new-1', String(options.body.world_id), options.body.parent_folder_id ? String(options.body.parent_folder_id) : null, options.body.name)
      return { data: created }
    }
    if (path.startsWith('/items/media_folders/') && (options?.method === undefined || options?.method === 'GET')) {
      const id = path.replace('/items/media_folders/', '')
      const resolved = typeof getFolder === 'function' ? getFolder(id) : getFolder
      return { data: resolved }
    }
    if (path.startsWith('/items/media_folders/') && options?.method === 'PATCH') {
      const id = path.replace('/items/media_folders/', '')
      const patched = onPatch ? onPatch(id, options.body) : row(id, WORLD_ID, null, options.body.name)
      return { data: patched }
    }
    if (path.startsWith('/files/') && options?.method === 'PATCH') {
      const id = path.replace('/files/', '')
      onFileMove?.(id, options.body)
      return { data: { id } }
    }
    return { data: null }
  })
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
})

describe('listFolders', () => {
  it('filters by world_id, converted to a Number', async () => {
    mockDirectus({ folders: [row('f1', WORLD_ID, null, 'Maps')] })

    const folders = await listFolders(WORLD_ID)

    expect(folders).toEqual([{ id: 'f1', worldId: WORLD_ID, parentFolderId: null, name: 'Maps', createdAt: '2026-01-01T00:00:00Z' }])
    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/items/media_folders')
    expect(call?.[1]?.query?.filter).toEqual({ world_id: { _eq: Number(WORLD_ID) } })
  })
})

describe('createFolder', () => {
  it('creates a top-level folder with no parent', async () => {
    mockDirectus({ folders: [] })

    const folder = await createFolder(WORLD_ID, { name: 'Maps' })

    expect(folder.name).toBe('Maps')
    expect(folder.parentFolderId).toBeNull()
    const createCall = directusServiceRequestMock.mock.calls.find(([path, opts]) => path === '/items/media_folders' && opts?.method === 'POST')
    expect(createCall?.[1]?.body).toMatchObject({ world_id: Number(WORLD_ID), parent_folder_id: null, name: 'Maps' })
  })

  it('rejects an empty name', async () => {
    mockDirectus({ folders: [] })
    await expect(createFolder(WORLD_ID, { name: '   ' })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects a name longer than the explicit maximum', async () => {
    mockDirectus({ folders: [] })
    const tooLong = 'x'.repeat(MAX_FOLDER_NAME_LENGTH + 1)
    await expect(createFolder(WORLD_ID, { name: tooLong })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects a case-insensitive duplicate name among siblings (same parent)', async () => {
    mockDirectus({ folders: [row('f1', WORLD_ID, null, 'Maps')] })
    await expect(createFolder(WORLD_ID, { name: 'maps' })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('allows the SAME name under a DIFFERENT parent -- duplicate-name rejection is scoped per-parent', async () => {
    mockDirectus({
      folders: [row('f1', WORLD_ID, null, 'Maps'), row('f2', WORLD_ID, 'other-parent', 'Unrelated')],
      getFolder: (id) => (id === 'other-parent' ? row('other-parent', WORLD_ID, null, 'Region A') : null)
    })

    const folder = await createFolder(WORLD_ID, { name: 'Maps', parentFolderId: 'other-parent' })
    expect(folder.name).toBe('Maps')
  })

  it('404s when the requested parent does not belong to this World', async () => {
    mockDirectus({ folders: [], getFolder: row('p1', OTHER_WORLD_ID, null, 'Foreign Parent') })
    await expect(createFolder(WORLD_ID, { name: 'Child', parentFolderId: 'p1' })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('rejects nesting beyond the explicit maximum depth', async () => {
    // Build a straight chain of MAX_FOLDER_DEPTH folders, each parented to
    // the previous one -- the next folder under the deepest one would be
    // one level too many.
    const chain: Row[] = []
    let parentId: string | null = null
    for (let i = 0; i < MAX_FOLDER_DEPTH; i++) {
      const id = `level-${i}`
      chain.push(row(id, WORLD_ID, parentId, `Level ${i}`))
      parentId = id
    }

    mockDirectus({
      folders: chain,
      getFolder: (id) => chain.find((f) => f.id === id) || null
    })

    await expect(createFolder(WORLD_ID, { name: 'Too Deep', parentFolderId: parentId })).rejects.toMatchObject({ statusCode: 400 })
  })

  // Boundary review -- "parent/depth validation handles malformed/cyclic
  // stored ancestry safely." Reparenting is not implemented by this pass,
  // so a cycle should never be CREATED by this code -- but depthOf's own
  // walk must still terminate safely (never hang) if the STORED data
  // somehow already contains one (manual tampering, a future reparenting
  // bug, a bad migration). A→B→A, two nodes, each other's parent.
  it('a cyclic stored ancestry fails safely (a bounded 500), rather than hanging, when computing depth for a new child', async () => {
    const cycle: Row[] = [
      row('a', WORLD_ID, 'b', 'A'),
      row('b', WORLD_ID, 'a', 'B')
    ]

    mockDirectus({
      folders: cycle,
      getFolder: (id) => cycle.find((f) => f.id === id) || null
    })

    await expect(createFolder(WORLD_ID, { name: 'Child', parentFolderId: 'a' })).rejects.toMatchObject({ statusCode: 500 })
  })

  // A folder that is its OWN parent -- the degenerate one-node cycle.
  it('a folder whose stored parent is itself fails safely rather than hanging', async () => {
    const selfParented: Row[] = [row('self', WORLD_ID, 'self', 'Self')]

    mockDirectus({
      folders: selfParented,
      getFolder: (id) => selfParented.find((f) => f.id === id) || null
    })

    await expect(createFolder(WORLD_ID, { name: 'Child', parentFolderId: 'self' })).rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('renameFolder', () => {
  it('renames a folder that belongs to this World', async () => {
    mockDirectus({
      folders: [row('f1', WORLD_ID, null, 'Old Name')],
      getFolder: row('f1', WORLD_ID, null, 'Old Name')
    })

    const folder = await renameFolder(WORLD_ID, 'f1', 'New Name')
    expect(folder.name).toBe('New Name')
  })

  it('404s when the folder belongs to a different World -- never confirms cross-World existence', async () => {
    mockDirectus({ folders: [], getFolder: row('f1', OTHER_WORLD_ID, null, 'Foreign') })
    await expect(renameFolder(WORLD_ID, 'f1', 'New Name')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('rejects a rename that collides with a sibling, but allows renaming to its OWN current name', async () => {
    mockDirectus({
      folders: [row('f1', WORLD_ID, null, 'Maps'), row('f2', WORLD_ID, null, 'Characters')],
      getFolder: (id) => [row('f1', WORLD_ID, null, 'Maps'), row('f2', WORLD_ID, null, 'Characters')].find((f) => f.id === id) || null
    })

    await expect(renameFolder(WORLD_ID, 'f2', 'Maps')).rejects.toMatchObject({ statusCode: 409 })
    await expect(renameFolder(WORLD_ID, 'f1', 'Maps')).resolves.toMatchObject({ name: 'Maps' })
  })

  it('does not change parentFolderId -- this function only ever updates name', async () => {
    let patchedBody: any = null
    mockDirectus({
      folders: [row('f1', WORLD_ID, 'parent-1', 'Old Name')],
      getFolder: row('f1', WORLD_ID, 'parent-1', 'Old Name'),
      onPatch: (id, body) => {
        patchedBody = body
        return row(id, WORLD_ID, 'parent-1', body.name)
      }
    })

    await renameFolder(WORLD_ID, 'f1', 'New Name')
    expect(patchedBody).toEqual({ name: 'New Name' })
  })
})

describe('moveFileToFolder', () => {
  it('moves a file into a folder that belongs to this World -- writes folder_ref only', async () => {
    let moveBody: any = null
    mockDirectus({
      getFolder: row('101', WORLD_ID, null, 'Maps'),
      onFileMove: (_id, body) => { moveBody = body }
    })

    await moveFileToFolder(WORLD_ID, 'file-1', '101')
    expect(moveBody).toEqual({ folder_ref: 101 })
  })

  it('moves a file back to Unfiled (folderId: null) -- writes folder_ref: null, no folder lookup needed', async () => {
    let moveBody: any = null
    mockDirectus({ onFileMove: (_id, body) => { moveBody = body } })

    await moveFileToFolder(WORLD_ID, 'file-1', null)

    expect(moveBody).toEqual({ folder_ref: null })
    // No folder lookup was needed for Unfiled -- only /files/:id was called.
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(1)
  })

  it('404s, and never touches the file, when the destination folder does not belong to this World', async () => {
    mockDirectus({ getFolder: row('101', OTHER_WORLD_ID, null, 'Foreign') })

    await expect(moveFileToFolder(WORLD_ID, 'file-1', '101')).rejects.toMatchObject({ statusCode: 404 })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-1', expect.anything())
  })

  it('never calls any usage-tracking surface -- moving a file is organization metadata only', async () => {
    mockDirectus({ getFolder: row('101', WORLD_ID, null, 'Maps') })

    await moveFileToFolder(WORLD_ID, 'file-1', '101')

    const calledPaths = directusServiceRequestMock.mock.calls.map(([path]) => path)
    expect(calledPaths.every((path: string) => path.startsWith('/files/') || path.startsWith('/items/media_folders'))).toBe(true)
  })
})

describe('folderBelongsToWorld', () => {
  it('returns true for a folder that belongs to this World', async () => {
    mockDirectus({ getFolder: row('f1', WORLD_ID, null, 'Maps') })
    expect(await folderBelongsToWorld(WORLD_ID, 'f1')).toBe(true)
  })

  it('returns false for a folder that belongs to a different World', async () => {
    mockDirectus({ getFolder: row('f1', OTHER_WORLD_ID, null, 'Foreign') })
    expect(await folderBelongsToWorld(WORLD_ID, 'f1')).toBe(false)
  })

  it('returns false, not throw, when the lookup fails', async () => {
    directusServiceRequestMock.mockRejectedValue(new Error('directus unavailable'))
    expect(await folderBelongsToWorld(WORLD_ID, 'f1')).toBe(false)
  })
})
