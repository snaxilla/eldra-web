// Unit tests for POST /api/worlds/:id/media/delete-batch
// (server/api/worlds/[id]/media/delete-batch.post.ts).
//
// Gallery Final Pass -- Delete Selected. Focused coverage of three
// explicit safety properties for this route, per the task that asked for
// them: (1) a wrong-World/foreign id is never deleted, (2) a denied scan
// admission deletes NOTHING in the request, and (3) a reference added
// after the client's own preview (i.e. the fresh server-side scan, not
// whatever the dialog showed when it opened) blocks that file. General
// per-outcome coverage (blocked/history-only/deleted/failed/malformed/
// cap) is included alongside, matching usage-batch.post.test.ts's own
// established mocking conventions for this route family (mock
// checkFilesUsageBatch/verifyFilesBelongToWorld directly -- their own
// logic is covered exhaustively in tests/server/utils/media-usage.test.ts
// -- but keep withUsageScanAdmission/UsageScanBusyError REAL via a
// partial mock, since the admission-denial test needs the genuine
// module-level guard, not a stub that could silently diverge from the
// real control flow).
//
// Fixture ids are UUID-shaped (Directus's own `directus_files.id` is a
// `uuid`-typed primary key) -- this route validates file-id SHAPE, so a
// non-UUID fixture string would be silently dropped before ever reaching
// verifyFilesBelongToWorld.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

import type { Principal } from '../../../../../../server/utils/authorization'

const h3Mocks = vi.hoisted(() => ({ routerParams: {} as Record<string, string>, body: null as unknown }))

vi.mock('h3', async () => {
  const actual = await vi.importActual<typeof import('h3')>('h3')
  return {
    ...actual,
    getRouterParam: (_event: unknown, name: string) => h3Mocks.routerParams[name],
    readBody: async () => h3Mocks.body
  }
})

const { directusServiceRequestMock, clearCachedThumbnailMock, checkFilesUsageBatchMock, verifyFilesBelongToWorldMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  clearCachedThumbnailMock: vi.fn(),
  checkFilesUsageBatchMock: vi.fn(),
  verifyFilesBelongToWorldMock: vi.fn()
}))

vi.mock('../../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

vi.mock('../../../../../../server/utils/media-thumbnails', () => ({
  clearCachedThumbnail: clearCachedThumbnailMock
}))

vi.mock('../../../../../../server/utils/media-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../../server/utils/media-usage')>()
  return {
    ...actual,
    checkFilesUsageBatch: checkFilesUsageBatchMock,
    verifyFilesBelongToWorld: verifyFilesBelongToWorldMock
  }
})

const handlerModule = await import('../../../../../../server/api/worlds/[id]/media/delete-batch.post')
const handler = handlerModule.default

const WORLD_ID = '6'

const FILE_A = '11111111-1111-1111-1111-111111111111'
const FILE_B = '22222222-2222-2222-2222-222222222222'
const FILE_C = '33333333-3333-3333-3333-333333333333'
const FOREIGN_FILE = '44444444-4444-4444-4444-444444444444'
const MALFORMED_ID = 'not-a-uuid'

function adminPrincipal(worldId: string): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.read', 'world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function playerPrincipal(worldId: string): Principal {
  return {
    accountId: 'player-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.read'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(principal: Principal | null): H3Event {
  return { context: { principal } } as unknown as H3Event
}

beforeEach(() => {
  h3Mocks.routerParams = { id: WORLD_ID }
  h3Mocks.body = { fileIds: [] }
  directusServiceRequestMock.mockReset()
  clearCachedThumbnailMock.mockReset()
  checkFilesUsageBatchMock.mockReset()
  verifyFilesBelongToWorldMock.mockReset()
  // Default: every requested id belongs to this World, and every file
  // scans as unused -- individual tests narrow this down.
  verifyFilesBelongToWorldMock.mockImplementation(async (_worldId: string, fileIds: string[]) => new Set(fileIds))
  // Default: every scanned id comes back unused ('none'), so a test that
  // doesn't care about usage status gets a real, deletable file by
  // default -- individual tests override this when they need a specific
  // status (in-use/unknown/history-only).
  checkFilesUsageBatchMock.mockImplementation(async (_worldId: string, fileIds: string[]) => {
    const map = new Map()
    for (const id of fileIds) map.set(id, { status: 'none', places: [] })
    return map
  })
  directusServiceRequestMock.mockResolvedValue({ data: { id: 'deleted' } })
})

describe('POST /api/worlds/:id/media/delete-batch -- auth/validation', () => {
  it('fails with 401 when no principal is present', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    await expect(handler(fakeEvent(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('fails with 403 for a Principal lacking world.entity.edit', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    await expect(handler(fakeEvent(playerPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('rejects a request over the selection cap with 400, before any lookup or scan', async () => {
    h3Mocks.body = { fileIds: Array.from({ length: 21 }, (_, i) => `${i}1111111-1111-1111-1111-111111111111`) }
    await expect(handler(fakeEvent(adminPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 400 })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
  })

  it('a request made up ENTIRELY of malformed ids is silently empty -- same treatment as "nothing submitted," never calling ownership or delete', async () => {
    h3Mocks.body = { fileIds: [MALFORMED_ID] }
    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(result).toEqual({ worldId: WORLD_ID, results: {} })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('a malformed id MIXED with a real id is reported failed/not-found, and never reaches a delete call, while the real id is unaffected', async () => {
    h3Mocks.body = { fileIds: [MALFORMED_ID, FILE_A] }
    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(result.results[MALFORMED_ID]).toEqual({ status: 'failed', error: 'File not found in this world.' })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith(`/files/${MALFORMED_ID}`, { method: 'DELETE' })
    expect(result.results[FILE_A]).toEqual({ status: 'deleted' })
  })

  it('an empty fileIds list makes no ownership/scan/delete calls at all', async () => {
    h3Mocks.body = { fileIds: [] }
    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(result).toEqual({ worldId: WORLD_ID, results: {} })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/worlds/:id/media/delete-batch -- safety property 1: wrong-World ids are never deleted', () => {
  it('an id belonging to a different World is reported failed/not-found and never deleted, while a real sibling id in the same request is still deleted', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FOREIGN_FILE] }
    // Only FILE_A actually belongs to this World -- FOREIGN_FILE is
    // omitted from the owned set, exactly as verifyFilesBelongToWorld's
    // real implementation would for a foreign id.
    verifyFilesBelongToWorldMock.mockResolvedValue(new Set([FILE_A]))

    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.results[FOREIGN_FILE]).toEqual({ status: 'failed', error: 'File not found in this world.' })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith(`/files/${FOREIGN_FILE}`, { method: 'DELETE' })
    // The real sibling is unaffected by the foreign id's presence in the
    // same request -- the ownership failure never poisons the rest of
    // the batch.
    expect(result.results[FILE_A]).toEqual({ status: 'deleted' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith(`/files/${FILE_A}`, { method: 'DELETE' })
    // The usage scan itself only ever ran against the OWNED set -- the
    // foreign id was never even passed to it.
    expect(checkFilesUsageBatchMock).toHaveBeenCalledWith(WORLD_ID, [FILE_A], expect.anything())
  })

  it('a request made up ENTIRELY of foreign/nonexistent ids deletes nothing and never calls the scan at all', async () => {
    h3Mocks.body = { fileIds: [FOREIGN_FILE] }
    verifyFilesBelongToWorldMock.mockResolvedValue(new Set())

    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.results[FOREIGN_FILE]).toEqual({ status: 'failed', error: 'File not found in this world.' })
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/worlds/:id/media/delete-batch -- safety property 2: denied scan admission deletes nothing', () => {
  it('when the one whole-batch scan is denied admission, the route throws 503 and issues ZERO delete calls for ANY id in the request', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FILE_B, FILE_C] }

    const { UsageScanBusyError } = await import('../../../../../../server/utils/media-usage')
    checkFilesUsageBatchMock.mockRejectedValue(new UsageScanBusyError('busy'))

    await expect(handler(fakeEvent(adminPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 503 })

    // Not "some skipped" -- literally no delete call was ever made, for
    // any id, including ones that would otherwise have been deletable.
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('admission is requested exactly ONCE for the whole batch, not once per file', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FILE_B, FILE_C] }
    await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(checkFilesUsageBatchMock).toHaveBeenCalledTimes(1)
    expect(checkFilesUsageBatchMock).toHaveBeenCalledWith(WORLD_ID, expect.arrayContaining([FILE_A, FILE_B, FILE_C]), expect.anything())
  })
})

describe('POST /api/worlds/:id/media/delete-batch -- safety property 3: a reference added after preview blocks that file', () => {
  it('a file the caller selected as (implicitly) deletable, but whose FRESH scan now reports in-use, is blocked and never deleted -- the fresh scan is the only authority, not the client\'s prior expectation', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    // Simulates a reference appearing between the confirmation dialog
    // opening and this request's own scan running -- the route has no
    // way to know the file was "supposed to" be unused; it only ever
    // acts on this call's result.
    checkFilesUsageBatchMock.mockResolvedValue(new Map([
      [FILE_A, { status: 'in-use', places: [{ surface: 'entities.image', label: 'Acid Splash', protected: false }] }]
    ]))

    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.results[FILE_A].status).toBe('blocked')
    expect(result.results[FILE_A].usageStatus).toBe('in-use')
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith(`/files/${FILE_A}`, { method: 'DELETE' })
  })

  it('a late reference on one file in a batch does not block its unaffected siblings', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FILE_B] }
    checkFilesUsageBatchMock.mockResolvedValue(new Map([
      [FILE_A, { status: 'in-use', places: [{ surface: 'entities.image', label: 'Acid Splash', protected: false }] }],
      [FILE_B, { status: 'none', places: [] }]
    ]))

    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.results[FILE_A].status).toBe('blocked')
    expect(result.results[FILE_B]).toEqual({ status: 'deleted' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith(`/files/${FILE_B}`, { method: 'DELETE' })
  })
})

describe('POST /api/worlds/:id/media/delete-batch -- other outcomes', () => {
  it('an unknown/incomplete scan result blocks the file and surfaces failedSurfaces', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    checkFilesUsageBatchMock.mockResolvedValue(new Map([
      [FILE_A, { status: 'unknown', places: [], diagnostics: { failedSurfaces: ['entities.image'] } }]
    ]))

    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.results[FILE_A].status).toBe('blocked')
    expect(result.results[FILE_A].usageStatus).toBe('unknown')
    expect(result.results[FILE_A].failedSurfaces).toEqual(['entities.image'])
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('a history-only file is blocked without acknowledgement, and deleted once acknowledged', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    checkFilesUsageBatchMock.mockResolvedValue(new Map([
      [FILE_A, { status: 'history-only', places: [{ surface: 'entities.image', label: 'Old Draft', protected: false }] }]
    ]))

    const blocked: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(blocked.results[FILE_A].status).toBe('blocked')
    expect(directusServiceRequestMock).not.toHaveBeenCalled()

    h3Mocks.body = { fileIds: [FILE_A], acknowledgeHistoryOnly: true }
    const acked: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(acked.results[FILE_A]).toEqual({ status: 'deleted' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith(`/files/${FILE_A}`, { method: 'DELETE' })
  })

  it('a failed Directus delete call is reported as failed, and does not prevent other files in the same batch from succeeding', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FILE_B] }
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path === `/files/${FILE_A}`) throw new Error('boom')
      return { data: { id: 'deleted' } }
    })

    const result: any = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.results[FILE_A]).toEqual({ status: 'failed', error: 'boom' })
    expect(result.results[FILE_B]).toEqual({ status: 'deleted' })
    expect(clearCachedThumbnailMock).toHaveBeenCalledWith(FILE_B)
    expect(clearCachedThumbnailMock).not.toHaveBeenCalledWith(FILE_A)
  })
})
