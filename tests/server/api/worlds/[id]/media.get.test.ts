// Unit tests for GET /api/worlds/:id/media (server/api/worlds/[id]/media.get.ts).
//
// Content Workspaces & Studio Phase 0, Area 1 -- Media Gallery World
// scoping. Confirmed root cause: this route required no capability at
// all, and its Directus query never filtered by World -- it returned
// every image file in the instance to any authenticated caller. These
// tests prove (a) the route is now gated behind `world.entity.edit`,
// matching upload/delete, and (b) the Directus query is now scoped to the
// requesting World via the `world_id` field
// (scripts/directus/create-media-world-scope-schema.mjs), so World A's
// listing can never surface World B's files.
//
// Unified Gallery Pass 1 (responsive browsing + batched usage) -- this
// route used to also run a full checkFilesUsageBatch scan inline on
// every listing request (one query per usage surface, alongside the
// `/files` call). That scan is now a SEPARATE, caller-initiated endpoint
// (POST .../media/usage-batch -- see usage-batch.post.test.ts) and never
// runs as a side effect of listing -- the "zero usage scans on listing"
// describe block below is this pass's own regression test for that.
//
// requireCapability is exercised for REAL (not mocked), matching
// tests/server/api/worlds/[id]/rolls/index.get.test.ts's own precedent --
// this is about proving the real authorization system gates this route,
// not about re-testing requireCapability itself.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

import type { Principal } from '../../../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn()
}))

vi.mock('../../../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

const handlerModule = await import('../../../../../server/api/worlds/[id]/media.get')
const handler = handlerModule.default

function adminPrincipal(worldId: string, accountId = 'admin-1'): Principal {
  return {
    accountId,
    platformCapabilities: new Set(),
    // Every real role bundle that grants `world.entity.edit` grants
    // `world.read` alongside it (authorization.ts's WORLDBUILDER_CAPABILITIES/
    // GM_CAPABILITIES) -- included here too, since media-usage.ts's own
    // record-visibility checks (mayReadRecord) require it independently.
    worldCapabilities: new Map([[worldId, new Set(['world.read', 'world.entity.edit'])]]),
    accountLookupKeys: []
  }
}

// A real membership that holds no edit capability -- not "no membership
// at all" -- so this exercises `can()`'s own capability-set check, not
// just its "no membership row" branch.
function playerPrincipal(worldId: string, accountId = 'player-1'): Principal {
  return {
    accountId,
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[worldId, new Set(['world.read'])]]),
    accountLookupKeys: []
  }
}

// h3's getQuery(event) reads event.path (via ufo's getQuery) -- same
// convention as tests/server/api/worlds/[id]/rolls/index.get.test.ts.
function fakeEvent(worldId: string, principal: Principal | null, query: Record<string, string> = {}): H3Event {
  const search = new URLSearchParams(query).toString()
  return {
    context: { principal, params: { id: worldId } },
    path: `/api/worlds/${worldId}/media${search ? `?${search}` : ''}`
  } as unknown as H3Event
}

// Routes `/files` to `filesResponse` (defaulting to an empty list) and
// every usage-surface call (worlds/entities/maps/etc.) to an empty
// result -- these tests are about THIS route's own listing/scoping/
// capability behavior, not media-usage.ts's per-surface logic (covered
// exhaustively in tests/server/utils/media-usage.test.ts).
function mockFilesResponse(filesResponse: any = { data: [] }) {
  directusServiceRequestMock.mockImplementation(async (path: string) => {
    if (path === '/files') return filesResponse
    if (path.startsWith('/items/worlds/')) return { data: { id: 'w' } }
    return { data: [] }
  })
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  mockFilesResponse()
})

describe('GET /api/worlds/:id/media', () => {
  it('fails with 401 when no principal is present', async () => {
    await expect(handler(fakeEvent('6', null))).rejects.toMatchObject({ statusCode: 401 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('fails with 403 for an authenticated Principal who lacks world.entity.edit for this World', async () => {
    await expect(handler(fakeEvent('6', playerPrincipal('6')))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('fails with 403 for a World this Principal holds no membership in at all -- "missing/nonexistent World" follows the same established behavior as every other capability-gated route, with no separate 404 branch', async () => {
    // adminPrincipal('6') holds a membership for World 6 only; requesting World 999
    // (which does not exist) resolves to no membership row, exactly like a World
    // that genuinely does not exist -- can()'s own "no membership row means no
    // access" rule, unchanged by this fix.
    await expect(handler(fakeEvent('999', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('allows a Principal holding world.entity.edit for this World to list media', async () => {
    mockFilesResponse({
      data: [{ id: 'file-1', title: 'Shortsword', filename_download: 'shortsword.png', type: 'image/png', filesize: 10 }]
    })

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(result.files).toHaveLength(1)
    expect(result.files[0].id).toBe('file-1')
  })

  it('scopes the Directus query to the requesting World via world_id, in addition to the image-type filter', async () => {
    await handler(fakeEvent('6', adminPrincipal('6')))

    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files', expect.objectContaining({
      method: 'GET',
      query: expect.objectContaining({
        filter: expect.objectContaining({
          world_id: { _eq: 6 },
          type: { _starts_with: 'image/' }
        })
      })
    }))
  })

  it('World A access does not expose World B media -- two differently-scoped requests query with two different world_id filters', async () => {
    mockFilesResponse({ data: [{ id: 'world-6-file', title: 'A' }] })
    const resultA = await handler(fakeEvent('6', adminPrincipal('6')))

    mockFilesResponse({ data: [{ id: 'world-7-file', title: 'B' }] })
    const resultB = await handler(fakeEvent('7', adminPrincipal('7')))

    expect(resultA.files.map((f: any) => f.id)).toEqual(['world-6-file'])
    expect(resultB.files.map((f: any) => f.id)).toEqual(['world-7-file'])

    const filesCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/files')
    expect(filesCalls[0][1].query.filter.world_id).toEqual({ _eq: 6 })
    expect(filesCalls[1][1].query.filter.world_id).toEqual({ _eq: 7 })
  })

  it('a Principal authorized for World 6 cannot use that authorization to list World 7 media', async () => {
    await expect(handler(fakeEvent('7', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 403 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('combines world_id scoping with a search term using the existing _or shape, unchanged', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { search: 'sword' }))

    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files', expect.objectContaining({
      query: expect.objectContaining({
        filter: expect.objectContaining({
          world_id: { _eq: 6 },
          type: { _starts_with: 'image/' },
          _or: [
            { title: { _icontains: 'sword' } },
            { filename_download: { _icontains: 'sword' } },
            { filename_disk: { _icontains: 'sword' } },
            { description: { _icontains: 'sword' } }
          ]
        })
      })
    }))
  })

  it('does not leak file metadata when unauthorized -- rejects before any Directus call and before the response is shaped', async () => {
    let rejected = false
    try {
      await handler(fakeEvent('6', playerPrincipal('6')))
    } catch (error) {
      rejected = true
      expect((error as { statusCode: number }).statusCode).toBe(403)
      // The established structured-error shape carries no file list, ids, or counts.
      expect(JSON.stringify(error)).not.toMatch(/file-|filename|filesize/)
    }
    expect(rejected).toBe(true)
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })
})

describe('GET /api/worlds/:id/media -- Unified Gallery Pass 2: folder scoping', () => {
  it('omitting `folder` (All Media) applies no folder_ref filter at all', async () => {
    await handler(fakeEvent('6', adminPrincipal('6')))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.filter).not.toHaveProperty('folder_ref')
  })

  it('folder=all behaves identically to omitting it', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { folder: 'all' }))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.filter).not.toHaveProperty('folder_ref')
  })

  it('folder=unfiled filters to files with no folder at all, not a specific folder id', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { folder: 'unfiled' }))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.filter?.folder_ref).toEqual({ _null: true })
  })

  it('a specific folder id scopes to files directly inside that folder, non-recursively', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { folder: '42' }))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.filter?.folder_ref).toEqual({ _eq: 42 })
  })

  it('search within a folder view still scopes by folder_ref alongside the search terms', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { folder: '42', search: 'sword' }))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.filter?.folder_ref).toEqual({ _eq: 42 })
    expect(call?.[1]?.query?.filter?._or).toBeDefined()
  })
})

describe('GET /api/worlds/:id/media -- Unified Gallery Pass 2: pagination', () => {
  it('uses a fixed, deterministic sort (uploaded_on desc, then id) -- never a client-controlled limit', async () => {
    await handler(fakeEvent('6', adminPrincipal('6')))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.sort).toBe('-uploaded_on,id')
    expect(call?.[1]?.query?.limit).toBeGreaterThan(0)
    expect(call?.[1]?.query?.offset).toBe(0)
  })

  it('forwards a client-supplied offset for "Load More"', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { offset: '60' }))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.offset).toBe(60)
  })

  it('clamps a negative or non-numeric offset to zero rather than forwarding it to Directus', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { offset: '-5' }))
    let call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.offset).toBe(0)

    directusServiceRequestMock.mockClear()
    await handler(fakeEvent('6', adminPrincipal('6'), { offset: 'not-a-number' }))
    call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.offset).toBe(0)
  })

  it('hasMore is true when a full page comes back, and nextOffset accounts for the page just returned', async () => {
    const limit = 60
    mockFilesResponse({ data: Array.from({ length: limit }, (_, i) => ({ id: `file-${i}`, title: `F${i}` })) })

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(result.hasMore).toBe(true)
    expect(result.nextOffset).toBe(limit)
  })

  it('hasMore is false when a short page comes back -- the only confident "nothing more" signal', async () => {
    mockFilesResponse({ data: [{ id: 'file-1', title: 'Only one' }] })

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(result.hasMore).toBe(false)
  })

  // Boundary review correction -- the original clamp (`Math.min(offset,
  // MAX_OFFSET)`) silently re-queried the SAME page forever once a
  // client's own nextOffset first exceeded MAX_OFFSET: hasMore stayed
  // true (a full page kept coming back), so nothing ever signaled that
  // paging had actually stopped making progress, and every file beyond
  // that point became permanently unreachable. Fixed: an offset beyond
  // MAX_OFFSET is rejected outright with an explicit `limitReached` flag
  // and hasMore forced false, never clamped-and-reused.
  it('an offset beyond MAX_OFFSET returns an explicit limitReached state instead of clamping and re-serving an earlier page', async () => {
    const result = await handler(fakeEvent('6', adminPrincipal('6'), { offset: '10000001' }))

    expect(result.limitReached).toBe(true)
    expect(result.hasMore).toBe(false)
    expect(result.files).toEqual([])
    // No Directus call at all -- a clamp-and-retry would have queried an
    // EARLIER offset than the client asked for, which is worse than no
    // query (silently returning data from a different page than requested).
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('an offset exactly at MAX_OFFSET is still a normal, valid page request', async () => {
    await handler(fakeEvent('6', adminPrincipal('6'), { offset: '10000000' }))

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/files')
    expect(call?.[1]?.query?.offset).toBe(10000000)
  })
})

describe('GET /api/worlds/:id/media -- Unified Gallery Pass 2 boundary review: pre-migration compatibility', () => {
  // `directus_files.folder_ref` does not exist until
  // scripts/directus/create-media-folders-schema.mjs has been run against
  // a given Directus instance (CLAUDE.md's Deployment Checklist -- schema
  // migration is a manual, separate step from deploying this code). These
  // tests simulate that window: the FIRST `/files` call (which always asks
  // for folder_ref) fails, exactly as an un-migrated Directus would reject
  // a request referencing an unknown field.
  function mockFolderRefUnavailable(successRows: any[] = []) {
    let call = 0
    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      if (path !== '/files') return { data: [] }
      call += 1
      if (call === 1) {
        const err: any = new Error('Forbidden')
        err.statusCode = 403
        err.data = { errors: [{ message: 'You don\'t have permission to access this.', extensions: { code: 'FORBIDDEN' } }] }
        throw err
      }
      // Second attempt (fields without folder_ref) succeeds.
      expect(options?.query?.fields).not.toMatch(/folder_ref/)
      return { data: successRows }
    })
  }

  it('an ordinary "All Media" listing retries without folder_ref and still returns files (pre-migration)', async () => {
    mockFolderRefUnavailable([{ id: 'file-1', title: 'Shortsword' }])

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(result.files.map((f: any) => f.id)).toEqual(['file-1'])
    // Every file is reported Unfiled -- the only honest answer when the
    // folder system's own field cannot be queried at all yet.
    expect(result.files[0].folderId).toBeNull()

    const filesCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/files')
    expect(filesCalls).toHaveLength(2)
    expect(filesCalls[0][1].query.fields).toMatch(/folder_ref/)
    expect(filesCalls[1][1].query.fields).not.toMatch(/folder_ref/)
  })

  it('a folder-scoped request (unfiled/specific folder) does NOT retry -- that is a new capability allowed to fail loudly pre-migration', async () => {
    mockFolderRefUnavailable()

    await expect(handler(fakeEvent('6', adminPrincipal('6'), { folder: 'unfiled' }))).rejects.toThrow()

    const filesCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/files')
    expect(filesCalls).toHaveLength(1)
  })

  it('a failure unrelated to folder_ref (the retry also fails) is rethrown, never mislabeled as "schema absent"', async () => {
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      if (path !== '/files') return { data: [] }
      const err: any = new Error('Forbidden')
      err.statusCode = 403
      throw err
    })

    await expect(handler(fakeEvent('6', adminPrincipal('6')))).rejects.toMatchObject({ statusCode: 403 })

    // Both attempts were made (with and without folder_ref) -- the retry
    // genuinely happened, it just didn't help, so the real error surfaces.
    const filesCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/files')
    expect(filesCalls).toHaveLength(2)
  })
})

describe('GET /api/worlds/:id/media -- Unified Gallery Pass 1: zero usage scans on listing', () => {
  it('never attaches usage to a returned file -- usage is a separate, caller-initiated concern now', async () => {
    mockFilesResponse({
      data: [
        { id: 'file-1', title: 'A' },
        { id: 'file-2', title: 'B' }
      ]
    })

    const result = await handler(fakeEvent('6', adminPrincipal('6')))

    expect(result.files[0]).not.toHaveProperty('usage')
    expect(result.files[1]).not.toHaveProperty('usage')
  })

  it('issues exactly one Directus call (/files) -- no usage-surface query runs as a side effect of listing', async () => {
    mockFilesResponse({
      data: [
        { id: 'file-1', title: 'A' },
        { id: 'file-2', title: 'B' }
      ]
    })

    await handler(fakeEvent('6', adminPrincipal('6')))

    expect(directusServiceRequestMock).toHaveBeenCalledTimes(1)
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files', expect.anything())

    // None of checkFilesUsageBatch's own surfaces (loadWorldUsageContext)
    // were ever queried -- confirms the scan genuinely does not run here
    // anymore, not merely that its RESULT was stripped from the response.
    for (const surface of ['/items/worlds/', '/items/world_page_presentations', '/items/entities', '/items/maps', '/items/eras']) {
      const calls = directusServiceRequestMock.mock.calls.filter(([path]) => String(path).startsWith(surface))
      expect(calls).toHaveLength(0)
    }
  })
})
