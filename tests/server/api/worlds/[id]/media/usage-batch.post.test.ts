// Unit tests for POST /api/worlds/:id/media/usage-batch
// (server/api/worlds/[id]/media/usage-batch.post.ts).
//
// Unified Gallery Pass 1 (responsive browsing + batched usage). This
// route replaces the usage scan that used to run inline on every GET
// .../media listing request. Mocks checkFilesUsageBatch and
// verifyFilesBelongToWorld directly (their own per-surface/ownership
// logic is covered exhaustively in tests/server/utils/media-usage.test.ts)
// but keeps withUsageScanAdmission/UsageScanBusyError REAL via a partial
// mock (importOriginal) -- the admission-bound concurrency tests below
// need the genuine module-level counter, not a stub.
//
// Fixture ids below are UUID-shaped (Directus's own `directus_files.id`
// is a `uuid`-typed primary key) -- this route now validates file-id
// SHAPE (scan-admission-bypass follow-up), so a non-UUID fixture string
// would be silently dropped before ever reaching verifyFilesBelongToWorld,
// which would break most of these tests' own assertions about what gets
// called with what. The one deliberate exception is the malformed-id
// test group below, which exists specifically to exercise that filtering.
//
// `readBody`/`getRouterParam` stubbed via a partial `h3` mock, matching
// tests/server/api/worlds/content-workspace-binding-routes.test.ts's own
// established convention for exercising a real POST route handler
// without a real Nitro request stream.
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

const { checkFilesUsageBatchMock, verifyFilesBelongToWorldMock } = vi.hoisted(() => ({
  checkFilesUsageBatchMock: vi.fn(),
  verifyFilesBelongToWorldMock: vi.fn()
}))

vi.mock('../../../../../../server/utils/media-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../../server/utils/media-usage')>()
  return {
    ...actual,
    checkFilesUsageBatch: checkFilesUsageBatchMock,
    verifyFilesBelongToWorld: verifyFilesBelongToWorldMock
  }
})

const { MAX_CONCURRENT_USAGE_SCANS } = await import('../../../../../../server/utils/media-usage')
const handlerModule = await import('../../../../../../server/api/worlds/[id]/media/usage-batch.post')
const handler = handlerModule.default

const WORLD_ID = '6'

// Deterministic, UUID-shaped fixtures -- see this file's own header.
const FILE_A = '11111111-1111-1111-1111-111111111111'
const FILE_B = '22222222-2222-2222-2222-222222222222'
const FILE_C = '33333333-3333-3333-3333-333333333333'
const FOREIGN_FILE = '44444444-4444-4444-4444-444444444444'
const FOREIGN_FILE_2 = '55555555-5555-5555-5555-555555555555'
const RESOLVED_FILE = '66666666-6666-6666-6666-666666666666'
const FRESH_FILE = '77777777-7777-7777-7777-777777777777'

function slotFile(i: number): string {
  return `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
}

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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

beforeEach(() => {
  h3Mocks.routerParams = { id: WORLD_ID }
  h3Mocks.body = { fileIds: [] }
  checkFilesUsageBatchMock.mockReset()
  verifyFilesBelongToWorldMock.mockReset()
  verifyFilesBelongToWorldMock.mockImplementation(async (_worldId: string, fileIds: string[]) => new Set(fileIds))
  checkFilesUsageBatchMock.mockResolvedValue(new Map())
})

describe('POST /api/worlds/:id/media/usage-batch', () => {
  it('fails with 401 when no principal is present', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    await expect(handler(fakeEvent(null))).rejects.toMatchObject({ statusCode: 401 })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
  })

  it('fails with 403 for a Principal lacking world.entity.edit', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    await expect(handler(fakeEvent(playerPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 403 })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
  })

  it('returns an empty usage map, with no calls at all, for an empty fileIds list', async () => {
    h3Mocks.body = { fileIds: [] }
    const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(result).toEqual({ worldId: WORLD_ID, usage: {} })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
  })

  it('rejects a request naming more than the bounded max, without scanning anything -- checked on the RAW count, before dedup/format filtering', async () => {
    h3Mocks.body = { fileIds: Array.from({ length: 241 }, (_, i) => `file-${i}`) }
    await expect(handler(fakeEvent(adminPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 400 })
    expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
  })

  it('dedupes requested ids before checking ownership', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FILE_A, FILE_B, FILE_A] }
    await handler(fakeEvent(adminPrincipal(WORLD_ID)))
    expect(verifyFilesBelongToWorldMock).toHaveBeenCalledWith(WORLD_ID, [FILE_A, FILE_B])
  })

  it('calls checkFilesUsageBatch exactly ONCE for the whole requested set, regardless of how many ids are requested', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FILE_B, FILE_C] }
    checkFilesUsageBatchMock.mockResolvedValue(new Map([
      [FILE_A, { status: 'none', places: [] }],
      [FILE_B, { status: 'none', places: [] }],
      [FILE_C, { status: 'none', places: [] }]
    ]))

    await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(checkFilesUsageBatchMock).toHaveBeenCalledTimes(1)
    expect(checkFilesUsageBatchMock).toHaveBeenCalledWith(WORLD_ID, [FILE_A, FILE_B, FILE_C], expect.anything())
  })

  it('omits ids that do not belong to this World from the scan AND the response -- no leak of their existence elsewhere', async () => {
    h3Mocks.body = { fileIds: [FILE_A, FOREIGN_FILE] }
    verifyFilesBelongToWorldMock.mockResolvedValue(new Set([FILE_A]))
    checkFilesUsageBatchMock.mockResolvedValue(new Map([[FILE_A, { status: 'none', places: [] }]]))

    const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(checkFilesUsageBatchMock).toHaveBeenCalledWith(WORLD_ID, [FILE_A], expect.anything())
    expect(result.usage).toHaveProperty(FILE_A)
    expect(result.usage).not.toHaveProperty(FOREIGN_FILE)
  })

  it('returns an empty usage map, without scanning, when none of the requested ids belong to this World', async () => {
    h3Mocks.body = { fileIds: [FOREIGN_FILE, FOREIGN_FILE_2] }
    verifyFilesBelongToWorldMock.mockResolvedValue(new Set())

    const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result).toEqual({ worldId: WORLD_ID, usage: {} })
    expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
  })

  it('strips the internal recordId from every returned usage place', async () => {
    h3Mocks.body = { fileIds: [FILE_A] }
    checkFilesUsageBatchMock.mockResolvedValue(new Map([
      [FILE_A, { status: 'in-use', places: [{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Hero', protected: false }] }]
    ]))

    const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

    expect(result.usage[FILE_A].places).toEqual([{ surface: 'entity-image', label: 'Entity image: Hero', protected: false }])
  })

  describe('file-id format validation', () => {
    it('drops a malformed (non-UUID-shaped) id entirely -- never reaches verifyFilesBelongToWorld, never appears in the response', async () => {
      h3Mocks.body = { fileIds: ["'; DROP TABLE directus_files; --", 'not-a-uuid', ''] }

      const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

      expect(result).toEqual({ worldId: WORLD_ID, usage: {} })
      expect(verifyFilesBelongToWorldMock).not.toHaveBeenCalled()
      expect(checkFilesUsageBatchMock).not.toHaveBeenCalled()
    })

    it('a malformed id mixed with valid ids never poisons the valid ones -- they are scanned normally, the malformed one is just omitted', async () => {
      h3Mocks.body = { fileIds: [FILE_A, 'not-a-uuid', FILE_B] }
      checkFilesUsageBatchMock.mockResolvedValue(new Map([
        [FILE_A, { status: 'none', places: [] }],
        [FILE_B, { status: 'none', places: [] }]
      ]))

      const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))

      // The malformed id never reaches the ownership check's `_in` filter
      // at all -- only the two well-shaped ids do.
      expect(verifyFilesBelongToWorldMock).toHaveBeenCalledWith(WORLD_ID, [FILE_A, FILE_B])
      expect(result.usage).toHaveProperty(FILE_A)
      expect(result.usage).toHaveProperty(FILE_B)
      expect(result.usage).not.toHaveProperty('not-a-uuid')
    })
  })

  describe('server-side scan-concurrency admission bound', () => {
    it('respects the bound: a call beyond MAX_CONCURRENT_USAGE_SCANS is rejected with a controlled 503, never "no references found"', async () => {
      const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<Map<string, any>>())
      let gateIndex = 0
      checkFilesUsageBatchMock.mockImplementation(() => gates[gateIndex++]!.promise)

      const inFlight = gates.map((_gate, i) => {
        h3Mocks.body = { fileIds: [slotFile(i)] }
        return handler(fakeEvent(adminPrincipal(WORLD_ID)))
      })

      // One more concurrent request, while all of the above are still
      // genuinely pending (their gates are unresolved) -- must be
      // rejected immediately with a 503, never resolve with a usage
      // status at all (and definitely never 'none').
      h3Mocks.body = { fileIds: [RESOLVED_FILE] }
      await expect(handler(fakeEvent(adminPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 503 })

      gates.forEach((gate) => gate.resolve(new Map()))
      await Promise.all(inFlight)
    })

    it('recovers once a slot frees -- a fresh request after completion succeeds normally', async () => {
      const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<Map<string, any>>())
      let gateIndex = 0
      checkFilesUsageBatchMock.mockImplementation(() => gates[gateIndex++]!.promise)

      const inFlight = gates.map((_gate, i) => {
        h3Mocks.body = { fileIds: [slotFile(i)] }
        return handler(fakeEvent(adminPrincipal(WORLD_ID)))
      })

      h3Mocks.body = { fileIds: [RESOLVED_FILE] }
      await expect(handler(fakeEvent(adminPrincipal(WORLD_ID)))).rejects.toMatchObject({ statusCode: 503 })

      gates.forEach((gate) => gate.resolve(new Map([[RESOLVED_FILE, { status: 'none', places: [] }]])))
      await Promise.all(inFlight)

      // The bound's slots are all released now -- a brand new request,
      // with its own fresh (non-gated) mock resolution, must succeed.
      checkFilesUsageBatchMock.mockResolvedValueOnce(new Map([[FRESH_FILE, { status: 'none', places: [] }]]))
      verifyFilesBelongToWorldMock.mockResolvedValueOnce(new Set([FRESH_FILE]))

      h3Mocks.body = { fileIds: [FRESH_FILE] }
      const result = await handler(fakeEvent(adminPrincipal(WORLD_ID)))
      expect(result.usage[FRESH_FILE]).toEqual({ status: 'none', places: [] })
    })
  })
})
