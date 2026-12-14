// PHASE 2C.2C -- the generic block PUT refuses the two AUTHORITATIVE character
// blocks, and only those. Two authoritative blocks are never writable here:
//   catalogue_selection -- creation-owned identity.
//   progression          -- evolved state (level, subclass, acquired feats).
// Both are written only by dedicated workflows (creation; Level Manager confirm),
// which apply the authority a generic write would bypass. The ordinary-block test
// proves the protection is not a blanket refusal.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

// Nitro auto-imports these in production. Set BEFORE the handler module evaluates
// (hoisted above the imports), since its top-level defineEventHandler runs on import.
vi.hoisted(() => {
  const g = globalThis as any
  g.defineEventHandler = (fn: unknown) => fn
  g.getRouterParam = (event: any, name: string) => event.context.params?.[name]
  g.readBody = async (event: any) => event._requestBody
  g.createError = (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage ?? 'error'), { statusCode: input.statusCode })
})

vi.mock('h3', async () => {
  const actual = await vi.importActual<typeof import('h3')>('h3')
  return { ...actual, readBody: vi.fn(async (event: any) => event._requestBody) }
})


import handler from '../../../../../../../../server/api/worlds/[id]/entities/[entityId]/blocks/[blockKey].put'

const WORLD_ID = 5
const ENTITY_ID = 42

function event(blockKey: string, body: unknown = { data: { value: 1 } }): H3Event {
  return {
    context: {
      principal: {
        accountId: 'gm-1',
        platformCapabilities: new Set(),
        worldCapabilities: new Map([[String(WORLD_ID), new Set(['world.read', 'world.entity.edit'])]]),
        accountLookupKeys: []
      },
      params: { id: String(WORLD_ID), entityId: String(ENTITY_ID), blockKey }
    },
    node: { req: {}, res: { statusCode: 200 } },
    _requestBody: body
  } as unknown as H3Event
}

// The handler's own dxFetch calls the network `fetch` directly. The real seam is
// that boundary: every non-GET request is a write the test records.
type Call = { url: string, method: string }
let calls: Call[] = []

function writes() {
  return calls.filter((call) => call.method !== 'GET')
}

function fakeResponse(body: unknown) {
  const text = body === null ? '' : JSON.stringify(body)
  return { ok: true, status: 200, text: async () => text }
}

beforeEach(() => {
  process.env.DIRECTUS_URL = 'http://directus.test'
  process.env.DIRECTUS_TOKEN = 'test-token'
  calls = []
  vi.stubGlobal('fetch', async (url: string, init: { method?: string } = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ url, method })
    if (url.includes(`/items/entities/${ENTITY_ID}`)) return fakeResponse({ data: { id: ENTITY_ID, world_id: WORLD_ID } })
    if (url.includes('/items/block_instances') && method === 'GET') return fakeResponse({ data: [{ id: 9 }] })
    return fakeResponse({ data: { id: 9 } })
  })
})

describe('generic block PUT -- authoritative character blocks are refused', () => {
  it.each(['catalogue_selection', 'progression'])('%s -> 403, and nothing is written', async (blockKey) => {
    await expect(handler(event(blockKey) as any)).rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })

  it('a progression write attempt carrying a forged feat is refused before any read-modify-write', async () => {
    await expect(handler(event('progression', { data: { classes: [], feats: [{ featRef: { packageId: 'x', slug: 'y' }, choiceKey: 'z' }] } }) as any))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })
})

describe('generic block PUT -- ordinary blocks still follow the existing behavior', () => {
  it('a non-authoritative block (notes) is not refused and is written', async () => {
    await expect(handler(event('notes', { data: { text: 'hello' } }) as any)).resolves.toBeDefined()
    expect(writes().length).toBeGreaterThan(0)
  })
})

// Restricted Article Blocks pass -- write-side half of the single-gate
// guarantee (server/utils/article-restricted-blocks.ts's header). A
// non-Owner/GM principal is only ever shown a FILTERED view of an
// `article_override` that already contains a Restricted Block, so letting
// them save over it would silently erase content their own view omitted.
// The gate reads the EXISTING stored block, never the incoming body.
describe('generic block PUT -- article_override containing a restricted block is read-only for non-Owner/GM', () => {
  const RESTRICTED_HTML = '<p>Intro.</p><div data-eldra-restricted-block="true" data-eldra-audience-mode="gm-only"><p>Secret.</p></div>'
  const PLAIN_HTML = '<p>Just an ordinary article.</p>'

  function eventAs(worldCaps: string[], blockKey: string, body: unknown = { data: { markdown: 'new content' } }): H3Event {
    return {
      context: {
        principal: {
          accountId: 'principal-1',
          platformCapabilities: new Set(),
          worldCapabilities: new Map([[String(WORLD_ID), new Set(worldCaps)]]),
          accountLookupKeys: []
        },
        params: { id: String(WORLD_ID), entityId: String(ENTITY_ID), blockKey }
      },
      node: { req: {}, res: { statusCode: 200 } },
      _requestBody: body
    } as unknown as H3Event
  }

  function stubExistingArticleOverride(markdown: string | null) {
    vi.stubGlobal('fetch', async (url: string, init: { method?: string } = {}) => {
      const method = init.method ?? 'GET'
      calls.push({ url, method })
      if (url.includes(`/items/entities/${ENTITY_ID}`)) return fakeResponse({ data: { id: ENTITY_ID, world_id: WORLD_ID } })
      if (url.includes('/items/block_instances') && method === 'GET') {
        return fakeResponse({ data: markdown === null ? [] : [{ id: 9, data: { markdown } }] })
      }
      return fakeResponse({ data: { id: 9 } })
    })
  }

  it('a Worldbuilder (world.entity.edit only) is refused, and nothing is written', async () => {
    stubExistingArticleOverride(RESTRICTED_HTML)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], 'article_override') as any))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })

  it('Owner/GM (world.character.edit_any) may still save over it', async () => {
    stubExistingArticleOverride(RESTRICTED_HTML)
    await expect(handler(eventAs(['world.read', 'world.entity.edit', 'world.character.edit_any'], 'article_override') as any))
      .resolves.toBeDefined()
    expect(writes().length).toBeGreaterThan(0)
  })

  it('a Worldbuilder may still edit an article with no restricted block at all', async () => {
    stubExistingArticleOverride(PLAIN_HTML)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], 'article_override') as any))
      .resolves.toBeDefined()
    expect(writes().length).toBeGreaterThan(0)
  })

  it('a Worldbuilder may create a brand-new article_override block (nothing stored yet to protect)', async () => {
    stubExistingArticleOverride(null)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], 'article_override') as any))
      .resolves.toBeDefined()
    expect(writes().length).toBeGreaterThan(0)
  })

  // dec0 follow-up: the Insert-menu control that places a Restricted Block
  // is gated client-side (UI only), so the server must independently
  // refuse a non-Owner/GM request whose INCOMING body adds one to an
  // otherwise-plain article -- not just protect a block that already
  // exists.
  it('a Worldbuilder cannot add a NEW restricted block to a plain article (nothing stored yet)', async () => {
    stubExistingArticleOverride(null)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], 'article_override', { data: { markdown: RESTRICTED_HTML } }) as any))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })

  it('a Worldbuilder cannot add a NEW restricted block over an existing plain article', async () => {
    stubExistingArticleOverride(PLAIN_HTML)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], 'article_override', { data: { markdown: RESTRICTED_HTML } }) as any))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })

  it('Owner/GM may still add a new restricted block to a plain article', async () => {
    stubExistingArticleOverride(PLAIN_HTML)
    await expect(handler(eventAs(['world.read', 'world.entity.edit', 'world.character.edit_any'], 'article_override', { data: { markdown: RESTRICTED_HTML } }) as any))
      .resolves.toBeDefined()
    expect(writes().length).toBeGreaterThan(0)
  })
})

// GM-only articles by default pass -- write-side half. Only Owner/GM may
// change the stored whole-article `data.audience`; resending the current
// value unchanged is always allowed; omitting it entirely preserves the
// existing stored value instead of silently erasing it (this PUT
// replaces the whole `data` object, never merges it).
describe('generic block PUT -- whole-article audience change is Owner/GM-only', () => {
  function eventAs(worldCaps: string[], body: unknown): H3Event {
    return {
      context: {
        principal: {
          accountId: 'principal-1',
          platformCapabilities: new Set(),
          worldCapabilities: new Map([[String(WORLD_ID), new Set(worldCaps)]]),
          accountLookupKeys: []
        },
        params: { id: String(WORLD_ID), entityId: String(ENTITY_ID), blockKey: 'article_override' }
      },
      node: { req: {}, res: { statusCode: 200 } },
      _requestBody: body
    } as unknown as H3Event
  }

  let bodies: any[] = []

  function stubExisting(existingData: Record<string, unknown> | null) {
    bodies = []
    vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? 'GET'
      calls.push({ url, method })
      if (init.body) bodies.push(JSON.parse(init.body))
      if (url.includes(`/items/entities/${ENTITY_ID}`)) return fakeResponse({ data: { id: ENTITY_ID, world_id: WORLD_ID } })
      if (url.includes('/items/block_instances') && method === 'GET') {
        return fakeResponse({ data: existingData === null ? [] : [{ id: 9, data: existingData }] })
      }
      return fakeResponse({ data: { id: 9 } })
    })
  }

  function lastWrittenAudience() {
    return bodies.at(-1)?.data?.audience
  }

  it('a Worldbuilder resending the unchanged current audience is allowed', async () => {
    stubExisting({ markdown: 'hi', audience: { mode: 'gm-only' } })
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], { data: { markdown: 'hi', audience: { mode: 'gm-only' } } }) as any))
      .resolves.toBeDefined()
    expect(writes().length).toBeGreaterThan(0)
    expect(lastWrittenAudience()).toEqual({ mode: 'gm-only' })
  })

  it('a Worldbuilder cannot change gm-only to world', async () => {
    stubExisting({ markdown: 'hi', audience: { mode: 'gm-only' } })
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], { data: { markdown: 'hi', audience: { mode: 'world' } } }) as any))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })

  it('Owner/GM may change gm-only to world', async () => {
    stubExisting({ markdown: 'hi', audience: { mode: 'gm-only' } })
    await expect(handler(eventAs(['world.read', 'world.entity.edit', 'world.character.edit_any'], { data: { markdown: 'hi', audience: { mode: 'world' } } }) as any))
      .resolves.toBeDefined()
    expect(lastWrittenAudience()).toEqual({ mode: 'world' })
  })

  it('omitting the audience key entirely preserves the existing stored value instead of erasing it', async () => {
    stubExisting({ markdown: 'hi', audience: { mode: 'world' } })
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], { data: { markdown: 'updated prose' } }) as any))
      .resolves.toBeDefined()
    expect(lastWrittenAudience()).toEqual({ mode: 'world' })
  })

  it('a brand-new article_override block with no prior stored value may set any audience (nothing to protect yet, still Owner/GM-gated on an actual change)', async () => {
    stubExisting(null)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], { data: { markdown: 'hi', audience: { mode: 'gm-only' } } }) as any))
      .resolves.toBeDefined()
    expect(lastWrittenAudience()).toEqual({ mode: 'gm-only' })
  })

  it('a Worldbuilder cannot set a non-default audience on a brand-new block', async () => {
    stubExisting(null)
    await expect(handler(eventAs(['world.read', 'world.entity.edit'], { data: { markdown: 'hi', audience: { mode: 'world' } } }) as any))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(writes()).toHaveLength(0)
  })
})
