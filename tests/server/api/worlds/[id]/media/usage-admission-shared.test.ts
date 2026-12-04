// Scan-admission-bypass follow-up to Unified Gallery Pass 1.
//
// Proves that the batched usage endpoint (usage-batch.post.ts), the
// single-file usage-detail endpoint ([fileId]/usage.get.ts), and the
// single-file delete route ([fileId]/index.delete.ts) all draw from the
// SAME process-local admission bound (server/utils/media-usage.ts's
// withUsageScanAdmission) -- not three independent pools. Each route's
// own test file already covers its individual busy-state behavior; this
// file exists specifically to exercise them TOGETHER, since that is the
// one property no single route's own test can demonstrate alone.
//
// checkFilesUsageBatch/checkFileUsage are mocked, but withUsageScanAdmission/
// UsageScanBusyError/verifyFileBelongsToWorld/verifyFilesBelongToWorld are
// kept REAL via a partial mock (importOriginal) -- the whole point here is
// the genuine shared counter, not a stub of it.
import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

const {
  directusServiceRequestMock,
  clearCachedThumbnailMock,
  checkFileUsageMock,
  checkFilesUsageBatchMock
} = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  clearCachedThumbnailMock: vi.fn(),
  checkFileUsageMock: vi.fn(),
  checkFilesUsageBatchMock: vi.fn()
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
    checkFileUsage: checkFileUsageMock,
    checkFilesUsageBatch: checkFilesUsageBatchMock
    // verifyFileBelongsToWorld / verifyFilesBelongToWorld intentionally
    // left REAL -- they go through directusServiceRequest (mocked above
    // to resolve "everything belongs"), not a separate admission gate,
    // so there is nothing to stub here; keeping them real avoids a third
    // mock surface that would need to agree with the other two.
  }
})

const { MAX_CONCURRENT_USAGE_SCANS } = await import('../../../../../../server/utils/media-usage')
const batchHandler = (await import('../../../../../../server/api/worlds/[id]/media/usage-batch.post')).default
const detailHandler = (await import('../../../../../../server/api/worlds/[id]/media/[fileId]/usage.get')).default
const deleteHandler = (await import('../../../../../../server/api/worlds/[id]/media/[fileId]/index.delete')).default

const WORLD_ID = '6'

function slotFile(i: number): string {
  return `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
}

const DELETE_FILE = '99999999-9999-9999-9999-999999999999'
const DETAIL_FILE = '88888888-8888-8888-8888-888888888888'

function adminPrincipal(): Principal {
  return {
    accountId: 'admin-1',
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[WORLD_ID, new Set(['world.read', 'world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

function fakeEvent(fileId?: string): H3Event {
  return {
    context: { principal: adminPrincipal(), params: fileId ? { id: WORLD_ID, fileId } : { id: WORLD_ID } }
  } as unknown as H3Event
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

// Batch and detail requests take a DIFFERENT number of microtask hops to
// reach the admission gate (batch awaits readBody then
// verifyFilesBelongToWorld; detail awaits only verifyFileBelongsToWorld),
// so "call them in some order, then immediately assume the pool is full"
// is not a safe assumption the way it is for the other, same-shape-only
// admission tests in usage-batch.post.test.ts/index.delete.test.ts.
// Polling by yielding microtasks (not real time) until every expected
// caller has genuinely entered its gated scan removes that ambiguity.
async function flushUntil(check: () => boolean, maxTicks = 1000): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error('flushUntil: condition never became true')
}

beforeEach(() => {
  h3Mocks.routerParams = { id: WORLD_ID }
  h3Mocks.body = { fileIds: [] }
  directusServiceRequestMock.mockReset()
  clearCachedThumbnailMock.mockReset()
  checkFileUsageMock.mockReset()
  checkFilesUsageBatchMock.mockReset()

  // verifyFileBelongsToWorld / verifyFilesBelongToWorld (real) both call
  // directusServiceRequest under the hood -- make every requested file
  // resolve as belonging to this World (echo back whatever ids were
  // asked for in the batched `_in` form; echo the single id back for the
  // single-file form), so ownership is never the thing under test here.
  directusServiceRequestMock.mockImplementation(async (path: string, options?: any) => {
    if (path === '/files') {
      const ids: string[] = options?.query?.filter?.id?._in ?? []
      return { data: ids.map((id) => ({ id })) }
    }
    if (path.startsWith('/files/')) {
      return { data: { id: path.slice('/files/'.length), world_id: Number(WORLD_ID) } }
    }
    return { data: null }
  })
})

describe('shared scan-concurrency admission bound across batch / detail / delete', () => {
  it('a mix of batch, detail, and delete requests together never exceed the configured cap -- they share ONE pool, not three', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<any>())
    let gateIndex = 0
    let entered = 0

    function trackedGate() {
      const gate = gates[gateIndex++]!
      entered += 1
      return gate.promise
    }

    checkFilesUsageBatchMock.mockImplementation(() => trackedGate().then(() => new Map()))
    checkFileUsageMock.mockImplementation(() => trackedGate().then(() => ({ status: 'none' as const, places: [] })))

    const inFlight: Promise<unknown>[] = []

    // Slot 0: a batch-usage request.
    h3Mocks.routerParams = { id: WORLD_ID }
    h3Mocks.body = { fileIds: [slotFile(0)] }
    inFlight.push(batchHandler(fakeEvent()))

    // Slot 1: a single-file usage-detail request.
    h3Mocks.routerParams = { id: WORLD_ID, fileId: DETAIL_FILE }
    inFlight.push(detailHandler(fakeEvent(DETAIL_FILE)))

    // Any remaining slots: more batch requests, so the pool is exactly
    // full regardless of MAX_CONCURRENT_USAGE_SCANS's configured value.
    for (let i = inFlight.length; i < MAX_CONCURRENT_USAGE_SCANS; i++) {
      h3Mocks.routerParams = { id: WORLD_ID }
      h3Mocks.body = { fileIds: [slotFile(i)] }
      inFlight.push(batchHandler(fakeEvent()))
    }

    expect(inFlight.length).toBe(MAX_CONCURRENT_USAGE_SCANS)

    // Wait until every filler has GENUINELY entered its gated scan
    // (incremented the real admission counter), not merely "the promise
    // object exists" -- see flushUntil's own comment for why this
    // cannot be assumed from call order alone here.
    await flushUntil(() => entered === MAX_CONCURRENT_USAGE_SCANS)

    // The pool is now exactly full with a MIX of request kinds. A DELETE
    // attempt must still be rejected -- proving it draws from the same
    // shared pool, not an independent one of its own.
    h3Mocks.routerParams = { id: WORLD_ID, fileId: DELETE_FILE }
    await expect(deleteHandler(fakeEvent(DELETE_FILE))).rejects.toMatchObject({ statusCode: 503 })
    expect(directusServiceRequestMock).not.toHaveBeenCalledWith(`/files/${DELETE_FILE}`, { method: 'DELETE' })

    gates.forEach((gate) => gate.resolve(undefined))
    await Promise.all(inFlight)
  })

  it('a delete blocked by the admission bound makes ZERO Directus DELETE calls', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<Map<string, any>>())
    let gateIndex = 0
    let entered = 0
    checkFilesUsageBatchMock.mockImplementation(() => {
      const gate = gates[gateIndex++]!
      entered += 1
      return gate.promise
    })

    const inFlight = gates.map((_gate, i) => {
      h3Mocks.body = { fileIds: [slotFile(i)] }
      return batchHandler(fakeEvent())
    })

    // Delete reaches its own admission check in FEWER hops than a batch
    // request does (no readBody involved) -- wait for every filler to
    // have genuinely entered before attempting it, or delete could race
    // ahead and wrongly acquire a slot the pool hasn't actually filled
    // yet. See flushUntil's own comment.
    await flushUntil(() => entered === MAX_CONCURRENT_USAGE_SCANS)

    h3Mocks.routerParams = { id: WORLD_ID, fileId: DELETE_FILE }
    await expect(deleteHandler(fakeEvent(DELETE_FILE))).rejects.toMatchObject({ statusCode: 503 })

    const deleteCalls = directusServiceRequestMock.mock.calls.filter(
      ([path, options]: [string, any]) => path === `/files/${DELETE_FILE}` && options?.method === 'DELETE'
    )
    expect(deleteCalls).toHaveLength(0)
    expect(clearCachedThumbnailMock).not.toHaveBeenCalled()

    gates.forEach((gate) => gate.resolve(new Map()))
    await Promise.all(inFlight)
  })

  it('once capacity frees, a retried delete performs a FRESH scan before actually deleting -- never trusting state from the earlier blocked attempt', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<Map<string, any>>())
    let gateIndex = 0
    let entered = 0
    checkFilesUsageBatchMock.mockImplementation(() => {
      const gate = gates[gateIndex++]!
      entered += 1
      return gate.promise
    })

    const inFlight = gates.map((_gate, i) => {
      h3Mocks.body = { fileIds: [slotFile(i)] }
      return batchHandler(fakeEvent())
    })

    await flushUntil(() => entered === MAX_CONCURRENT_USAGE_SCANS)

    h3Mocks.routerParams = { id: WORLD_ID, fileId: DELETE_FILE }
    await expect(deleteHandler(fakeEvent(DELETE_FILE))).rejects.toMatchObject({ statusCode: 503 })
    expect(checkFileUsageMock).not.toHaveBeenCalled() // the blocked attempt never reached checkFileUsage at all

    gates.forEach((gate) => gate.resolve(new Map()))
    await Promise.all(inFlight)

    checkFileUsageMock.mockResolvedValueOnce({ status: 'none', places: [] })
    const result = await deleteHandler(fakeEvent(DELETE_FILE))

    expect(checkFileUsageMock).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ success: true, id: DELETE_FILE })
    expect(directusServiceRequestMock).toHaveBeenCalledWith(`/files/${DELETE_FILE}`, { method: 'DELETE' })
  })
})
