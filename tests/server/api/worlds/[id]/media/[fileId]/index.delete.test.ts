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
//
// Scan-admission-bypass follow-up -- checkFileUsage/verifyFileBelongsToWorld
// are mocked, but withUsageScanAdmission/UsageScanBusyError are kept REAL
// via a partial mock (importOriginal): this route now shares the genuine
// module-level admission counter with the batch-listing and usage-detail
// endpoints (no more exemption), and the busy-state tests below need the
// real gate, not a stub. A test exercising the SHARED pool across
// multiple route handlers at once lives in
// tests/server/api/worlds/[id]/media/usage-admission-shared.test.ts.
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../../../../../../server/utils/authorization'

const { directusServiceRequestMock, clearCachedThumbnailMock, checkFileUsageMock, verifyFileBelongsToWorldMock, h3Mocks } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  clearCachedThumbnailMock: vi.fn(),
  checkFileUsageMock: vi.fn(),
  verifyFileBelongsToWorldMock: vi.fn(),
  h3Mocks: { body: {} as any }
}))

// Unified Gallery Pass 2 (current vs. history-only usage) -- this route
// now reads a real JSON body (`acknowledgeHistoryOnly`), so `readBody`
// needs an actual implementation rather than the fake event's missing
// `node.req` stream (which the real h3 readBody would throw on). Mirrors
// usage-batch.post.test.ts's own identical pattern for the same reason.
vi.mock('h3', async () => {
  const actual = await vi.importActual<typeof import('h3')>('h3')
  return {
    ...actual,
    readBody: async () => h3Mocks.body
  }
})

vi.mock('../../../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

vi.mock('../../../../../../../server/utils/media-thumbnails', () => ({
  clearCachedThumbnail: clearCachedThumbnailMock
}))

vi.mock('../../../../../../../server/utils/media-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../../../server/utils/media-usage')>()
  return {
    ...actual,
    checkFileUsage: checkFileUsageMock,
    verifyFileBelongsToWorld: verifyFileBelongsToWorldMock
  }
})

const { MAX_CONCURRENT_USAGE_SCANS } = await import('../../../../../../../server/utils/media-usage')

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
  h3Mocks.body = {}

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

  // Production acceptance follow-up -- the owner saw "usage could not be
  // fully verified" with zero indication of why. When media-usage.ts's
  // own fail-closed computation names which surface(s) it couldn't scan
  // (diagnostics.failedSurfaces), this route must surface that detail in
  // BOTH the message and a structured `data.failedSurfaces`, not swallow
  // it the way the generic message above did.
  it('includes diagnostics.failedSurfaces in both the message and response data, when the server named them', async () => {
    checkFileUsageMock.mockResolvedValue({
      status: 'unknown',
      places: [],
      diagnostics: { failedSurfaces: ['Content Workspace overrides'] }
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('Content Workspace overrides'),
      data: { code: 'usage-unknown', failedSurfaces: ['Content Workspace overrides'] }
    })
  })

  it('falls back to the generic message, with no parenthetical, when no diagnostics are present', async () => {
    checkFileUsageMock.mockResolvedValue({ status: 'unknown', places: [] })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: "Could not fully verify this image's usage -- try again."
    })
  })

  it('blocks with 409 and a distinct message, never deletes, when usage is history-only and acknowledgement was NOT given', async () => {
    checkFileUsageMock.mockResolvedValue({
      status: 'history-only',
      places: [{ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 4 saved revisions', protected: true, kind: 'history' }]
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('Referenced by 4 saved revisions')
    })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('a missing body is treated exactly like acknowledgeHistoryOnly: false -- never an implicit yes', async () => {
    h3Mocks.body = undefined
    checkFileUsageMock.mockResolvedValue({
      status: 'history-only',
      places: [{ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 1 saved revision', protected: true, kind: 'history' }]
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 409 })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
  })

  it('deletes when usage is history-only AND acknowledgeHistoryOnly: true was explicitly sent', async () => {
    h3Mocks.body = { acknowledgeHistoryOnly: true }
    checkFileUsageMock.mockResolvedValue({
      status: 'history-only',
      places: [{ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 1 saved revision', protected: true, kind: 'history' }]
    })

    const result = await handler(fakeEvent('6', 'file-123', adminPrincipal('6')))

    expect(result).toEqual({ success: true, id: 'file-123' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).toHaveBeenCalledWith('file-123')
  })

  // "If new current usage appears after dialog opening, reject deletion" --
  // acknowledgement is only meaningful against the FRESH status this
  // request's own check just returned. A stale acknowledgement sent
  // alongside a status that has since become 'in-use' must still block,
  // not be treated as a bypass.
  it('acknowledgeHistoryOnly: true does NOT bypass a FRESH in-use result -- never a general force-delete', async () => {
    h3Mocks.body = { acknowledgeHistoryOnly: true }
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Hero', protected: false, kind: 'current' }]
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 409 })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
  })

  // Boundary review -- "a current protected reference still blocks
  // history-acknowledged deletion." The route's own branching (index.delete.ts)
  // only ever reads `usage.status`, never a place's own `protected` flag --
  // that flag only swaps the label text for a caller who can't read the
  // underlying record (media-usage.ts's PRIVACY note). The test above
  // already covers status === 'in-use' blocking regardless of
  // acknowledgement; this test confirms the SAME blocking behavior holds
  // when the current place is specifically the privacy-redacted
  // (`protected: true`, label "Protected reference") shape, since that is
  // the literal "protected reference" the review names -- not a separate
  // code path, but worth pinning explicitly so a future change that
  // special-cased `protected` places cannot silently slip through here.
  it('a current reference the caller cannot read (protected: true, label "Protected reference") still blocks deletion even with acknowledgeHistoryOnly: true', async () => {
    h3Mocks.body = { acknowledgeHistoryOnly: true }
    checkFileUsageMock.mockResolvedValue({
      status: 'in-use',
      places: [{ surface: 'world-banner', recordId: '6', label: 'Protected reference', protected: true, kind: 'current' }]
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('Protected reference')
    })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('DELETE /api/worlds/:id/media/:fileId -- scan-admission bound (no more exemption)', () => {
  it('a delete denied admission returns a controlled 503, makes NO Directus DELETE call, and never clears the thumbnail cache', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<any>())
    let gateIndex = 0
    checkFileUsageMock.mockImplementation(() => gates[gateIndex++]!.promise)

    // Fill every admission slot with other, still-pending usage checks.
    const inFlight = gates.map((_gate, i) => handler(fakeEvent('6', `held-${i}`, adminPrincipal('6'))))

    // One more delete, while the pool is genuinely full -- must be
    // rejected immediately, before it ever reaches the actual delete.
    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 503 })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()

    gates.forEach((gate) => gate.resolve({ status: 'none', places: [] }))
    await Promise.all(inFlight)
  })

  it('once capacity frees, a retried delete performs a FRESH checkFileUsage call before actually deleting -- the earlier blocked attempt never counted as a check', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<any>())
    let gateIndex = 0
    checkFileUsageMock.mockImplementation(() => gates[gateIndex++]!.promise)

    const inFlight = gates.map((_gate, i) => handler(fakeEvent('6', `held-${i}`, adminPrincipal('6'))))

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 503 })
    expect(checkFileUsageMock).toHaveBeenCalledTimes(MAX_CONCURRENT_USAGE_SCANS) // the blocked attempt never reached checkFileUsage at all

    gates.forEach((gate) => gate.resolve({ status: 'none', places: [] }))
    await Promise.all(inFlight)

    // Capacity is free now -- retry must call checkFileUsage again,
    // fresh, not reuse/trust anything from the earlier blocked attempt.
    checkFileUsageMock.mockResolvedValueOnce({ status: 'none', places: [] })
    const result = await handler(fakeEvent('6', 'file-123', adminPrincipal('6')))

    expect(checkFileUsageMock).toHaveBeenCalledTimes(MAX_CONCURRENT_USAGE_SCANS + 1)
    expect(result).toEqual({ success: true, id: 'file-123' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
  })
})

// Gallery acceptance repair, Section 2 -- every test above mocks
// checkFileUsage wholesale, which proves this ROUTE reacts correctly to
// an arbitrary status, but never actually exercises media-usage.ts's own
// Content Workspace scanning (covered unit-level in media-usage.test.ts).
// This block uses the REAL checkFileUsage (via importActual, bypassing
// the module-level mock above just for these tests) so the traced
// ambiguous-403 bug is proven end-to-end: a denied/ambiguous Content
// Workspace collection read must result in zero calls to the real
// Directus file DELETE, through this actual route handler, not just a
// correct return value from the usage module in isolation.
describe('DELETE /api/worlds/:id/media/:fileId -- real checkFileUsage, Content Workspace permission/absence ambiguity', () => {
  it('a 403 on content_workspace_entities (schema-absent OR permission-denied -- indistinguishable) blocks deletion with 409 and never calls the Directus file DELETE', async () => {
    const real = await vi.importActual<typeof import('../../../../../../../server/utils/media-usage')>(
      '../../../../../../../server/utils/media-usage'
    )
    checkFileUsageMock.mockImplementation(real.checkFileUsage)

    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    directusServiceRequestMock.mockImplementation(async (path: string, opts?: any) => {
      if (path === '/items/content_workspace_entities') throw forbidden
      if (path === '/items/content_entity_revisions') throw forbidden
      if (path === '/files/file-123' && opts?.method === 'DELETE') throw new Error('must not be called')
      return { data: [] }
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 409 })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('the same ambiguous 403, but on content_entity_revisions only, also blocks deletion and never calls DELETE', async () => {
    const real = await vi.importActual<typeof import('../../../../../../../server/utils/media-usage')>(
      '../../../../../../../server/utils/media-usage'
    )
    checkFileUsageMock.mockImplementation(real.checkFileUsage)

    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    directusServiceRequestMock.mockImplementation(async (path: string, opts?: any) => {
      if (path === '/items/content_entity_revisions') throw forbidden
      if (path === '/files/file-123' && opts?.method === 'DELETE') throw new Error('must not be called')
      return { data: [] }
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 409 })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('with no failures anywhere, the real checkFileUsage still allows a clean delete (sanity check the real wiring, not just the mock)', async () => {
    const real = await vi.importActual<typeof import('../../../../../../../server/utils/media-usage')>(
      '../../../../../../../server/utils/media-usage'
    )
    checkFileUsageMock.mockImplementation(real.checkFileUsage)

    directusServiceRequestMock.mockImplementation(async (path: string, opts?: any) => {
      if (path === '/files/file-123' && opts?.method === 'DELETE') return { data: { id: 'file-123' } }
      return { data: [] }
    })

    const result = await handler(fakeEvent('6', 'file-123', adminPrincipal('6')))

    expect(result).toEqual({ success: true, id: 'file-123' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
  })
})

// Maps-forbidden hotfix -- production repro: a fresh, genuinely
// unreferenced upload in World 4 could not be deleted, logging
// "[media-usage] usage scan incomplete for world 4 -- failed surfaces:
// Maps (forbidden)". Root cause (media-usage.ts's own comment on the
// `maps` query): the query requested a legacy `image` field no current
// write path has ever stored a value in, and Directus's ambiguous-403
// behavior for a nonexistent/unpermitted field 403'd the whole query.
// Fixed by requesting only `image_file`, the one field the real Maps
// routes have ever read or written. These three tests use the REAL
// checkFileUsage (same importActual pattern as the Content Workspace
// block above) to prove the fix end-to-end through the actual route.
describe('DELETE /api/worlds/:id/media/:fileId -- real checkFileUsage, Maps-forbidden hotfix', () => {
  it('a real map image_file reference blocks deletion with 409 and never calls the Directus file DELETE', async () => {
    const real = await vi.importActual<typeof import('../../../../../../../server/utils/media-usage')>(
      '../../../../../../../server/utils/media-usage'
    )
    checkFileUsageMock.mockImplementation(real.checkFileUsage)

    directusServiceRequestMock.mockImplementation(async (path: string, opts?: any) => {
      if (path === '/items/maps') return { data: [{ id: 'm1', title: 'Caldera', world: '6', image_file: 'file-123' }] }
      if (path === '/files/file-123' && opts?.method === 'DELETE') throw new Error('must not be called')
      return { data: [] }
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('Caldera')
    })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })

  it('a clean, complete scan (maps included, genuinely no reference) permits deletion -- the production regression this hotfix restores', async () => {
    const real = await vi.importActual<typeof import('../../../../../../../server/utils/media-usage')>(
      '../../../../../../../server/utils/media-usage'
    )
    checkFileUsageMock.mockImplementation(real.checkFileUsage)

    directusServiceRequestMock.mockImplementation(async (path: string, opts?: any) => {
      if (path === '/items/maps') return { data: [{ id: 'm1', title: 'Caldera', world: '6', image_file: 'some-other-file' }] }
      if (path === '/files/file-123' && opts?.method === 'DELETE') return { data: { id: 'file-123' } }
      return { data: [] }
    })

    const result = await handler(fakeEvent('6', 'file-123', adminPrincipal('6')))

    expect(result).toEqual({ success: true, id: 'file-123' })
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
  })

  it('a 403 on /items/maps (the exact production log line) blocks deletion with 409 and never calls the Directus file DELETE', async () => {
    const real = await vi.importActual<typeof import('../../../../../../../server/utils/media-usage')>(
      '../../../../../../../server/utils/media-usage'
    )
    checkFileUsageMock.mockImplementation(real.checkFileUsage)

    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    directusServiceRequestMock.mockImplementation(async (path: string, opts?: any) => {
      if (path === '/items/maps') throw forbidden
      if (path === '/files/file-123' && opts?.method === 'DELETE') throw new Error('must not be called')
      return { data: [] }
    })

    await expect(handler(fakeEvent('6', 'file-123', adminPrincipal('6')))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('Maps')
    })

    expect(directusServiceRequestMock).not.toHaveBeenCalledWith('/files/file-123', { method: 'DELETE' })
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()
  })
})
