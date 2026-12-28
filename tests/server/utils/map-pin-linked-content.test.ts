// Pin linked content: (1) a visible pin does not authorize its linked map, and
// (2) "Reveal linked map and article with this pin" reveals DIRECT targets only,
// authorizes each one, and reports partial failure honestly.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'
import type { MapVisibilityInfo } from '../../../server/utils/map-visibility'

const fetchMock = vi.fn()
const dx = vi.fn()

vi.hoisted(() => Object.assign(globalThis as Record<string, unknown>, {
  createError: (input: { statusCode: number, statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: (...args: unknown[]) => dx(...args) }))
// The real setter talks to Directus over axios; route it through the same fake.
vi.mock('../../../server/utils/map-data', () => ({
  setMapVisibility: async (mapId: string, visibility: string) => dx(`/items/maps/${mapId}`, { method: 'PATCH', body: { visibility } })
}))

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId, accountLookupKeys: [accountId], platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const W = '5'
const player = principal('p1', { [W]: ['world.read'] })
const gm = principal('gm', { [W]: ['world.read', 'world.character.edit_any', 'world.session.run', 'world.map.edit'] })
const MAP_INFO: MapVisibilityInfo = { id: 'map-1', worldId: W, visibility: null, layerVisibility: null, pinDefaultVisibility: null }

const ok = (data: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ data }) })

beforeEach(() => {
  fetchMock.mockReset(); dx.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  process.env.DIRECTUS_URL = 'https://directus.example.internal'
  process.env.DIRECTUS_TOKEN = 'test'
})

const { listPinsForMap, seedArticleArtworkFromPin } = await import('../../../server/utils/map-pins')
const { planLinkedReveal, applyLinkedReveal, linkedRevealComplete } = await import('../../../server/utils/map-pin-reveal')

describe('a visible pin does not authorize its linked map', () => {
  function serve(map: Record<string, unknown> | null) {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/items/map_pins?')) return ok([{ id: '1', map_id: 'map-1', title: 'Crater', linked_map_id: 'crater', visibility: 'world', reveal_linked_content: true }])
      if (url.includes('/items/maps/crater')) return ok(map)
      return ok([])
    })
  }

  it('a Player gets NO id/title/slug/artwork of a GM-only linked map, only that it is restricted', async () => {
    serve({ id: 'crater', world: W, title: 'Secret Crater', slug: 'secret-crater', image: 'file-1', visibility: 'private' })
    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)
    expect(pin!.linkedMap).toBeNull()
    expect(pin!.hasLinkedMap).toBe(false)
    expect(pin!.linkedMapRestricted).toBe(true)
    expect(pin!.linkedMapId).toBeNull()
    expect(JSON.stringify(pin)).not.toMatch(/Secret Crater|secret-crater|file-1/)
    expect(pin!.revealLinkedContent).toBe(false)
  })

  it('a Player gets the preview once the map is visible to Players', async () => {
    serve({ id: 'crater', world: W, title: 'Crater Map Test', slug: 'crater-map-test', visibility: 'world' })
    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)
    expect(pin!.linkedMap).toMatchObject({ id: 'crater', title: 'Crater Map Test', slug: 'crater-map-test' })
    expect(pin!.linkedMapRestricted).toBe(false)
  })

  it('a map from another World is restricted even if it is "visible"', async () => {
    serve({ id: 'crater', world: '99', title: 'Elsewhere', slug: 'x', visibility: 'world' })
    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)
    expect(pin!.linkedMap).toBeNull()
    expect(pin!.linkedMapRestricted).toBe(true)
  })

  it('the GM always gets the preview and the setting', async () => {
    serve({ id: 'crater', world: W, title: 'Secret Crater', slug: 'secret-crater', visibility: 'private' })
    const [pin] = await listPinsForMap('map-1', gm, MAP_INFO)
    expect(pin!.linkedMap?.title).toBe('Secret Crater')
    expect(pin!.revealLinkedContent).toBe(true)
  })

  it('a legacy pin (no setting) reads as pin-only, and a pin with no id link keeps working', async () => {
    fetchMock.mockImplementation(async (url: string) => url.includes('/items/map_pins?')
      ? ok([{ id: '2', map_id: 'map-1', title: 'Old', visibility: 'world' }])
      : ok([]))
    const [pin] = await listPinsForMap('map-1', gm, MAP_INFO)
    expect(pin!.revealLinkedContent).toBe(false)
    expect(pin!.linkedMapRestricted).toBe(false)
  })
})

describe('Reveal linked map and article with this pin', () => {
  type State = { mapVisibility: string | null, mapWorld: string, entityWorld: string, entityVisibility: string | null, audience: unknown, hasBlock: boolean, failMap?: boolean, failArticle?: boolean }
  let state: State
  const writes: Array<{ path: string, body: unknown }> = []

  function install() {
    dx.mockImplementation(async (path: string, options: { method?: string, query?: Record<string, unknown>, body?: Record<string, unknown> } = {}) => {
      if (options.method === 'PATCH' || options.method === 'POST') {
        writes.push({ path, body: options.body })
        if (path.startsWith('/items/maps/')) {
          if (state.failMap) throw new Error('boom')
          state.mapVisibility = String(options.body?.visibility)
          return { data: { visibility: state.mapVisibility } }
        }
        if (path.startsWith('/items/block_instances')) {
          if (state.failArticle) throw new Error('boom')
          state.audience = (options.body?.data as { audience?: unknown })?.audience
          state.hasBlock = true
          return { data: {} }
        }
      }
      if (path === '/items/maps') return { data: [{ id: 'm1', world: state.mapWorld, title: 'Crater Map Test', visibility: state.mapVisibility }] }
      if (path === '/items/entities') return { data: [{ id: '7', world_id: state.entityWorld, title: 'The Crater', entity_type: 'location', visibility: state.entityVisibility }] }
      if (path === '/items/block_instances') {
        return { data: state.hasBlock ? [{ id: 'b1', data: { markdown: 'KEEP <restricted>', audience: state.audience } }] : [] }
      }
      return { data: null }
    })
  }

  const ctx = { pinId: '1', mapId: 'map-1', worldId: W, entityId: '7', linkedMapId: 'm1', revealLinkedContent: true }

  beforeEach(() => {
    writes.length = 0
    state = { mapVisibility: 'private', mapWorld: W, entityWorld: W, entityVisibility: null, audience: { mode: 'gm-only' }, hasBlock: true }
    install()
  })

  it('the preview names exactly the two DIRECT targets and what would change', async () => {
    const plan = await planLinkedReveal(ctx, gm)
    expect(plan.map((t) => [t.kind, t.title, t.state])).toEqual([['map', 'Crater Map Test', 'will-reveal'], ['article', 'The Crater', 'will-reveal']])
    expect(writes).toHaveLength(0)
  })

  it('reveals the map and the article, verifies both, and changes nothing else', async () => {
    const result = await applyLinkedReveal(ctx, gm)
    expect(result.map((t) => t.state)).toEqual(['revealed', 'revealed'])
    expect(linkedRevealComplete(result)).toBe(true)
    // Exactly one map write and one article write: nothing recursive.
    expect(writes.map((w) => w.path)).toEqual(['/items/maps/m1', '/items/block_instances/b1'])
    expect(writes[0]!.body).toEqual({ visibility: 'world' })
    // The article's own content (incl. GM-only sections) is preserved; only the audience changes.
    expect(writes[1]!.body).toEqual({ data: { markdown: 'KEEP <restricted>', audience: { mode: 'world' } } })
  })

  it('a repeated Reveal is safe: nothing is written the second time', async () => {
    await applyLinkedReveal(ctx, gm)
    writes.length = 0
    const again = await applyLinkedReveal(ctx, gm)
    expect(again.map((t) => t.state)).toEqual(['already-visible', 'already-visible'])
    expect(writes).toHaveLength(0)
    expect(linkedRevealComplete(again)).toBe(true)
  })

  it('a non-Owner/GM cannot change either target through a pin (no escalation)', async () => {
    const worldbuilder = principal('wb', { [W]: ['world.read', 'world.map.edit', 'world.entity.edit'] })
    const result = await applyLinkedReveal(ctx, worldbuilder)
    expect(result.map((t) => t.state)).toEqual(['blocked', 'blocked'])
    expect(linkedRevealComplete(result)).toBe(false)
    expect(writes).toHaveLength(0)
  })

  it('targets in another World are blocked and never named', async () => {
    state.mapWorld = '99'; state.entityWorld = '99'
    const result = await applyLinkedReveal(ctx, gm)
    expect(result.every((t) => t.state === 'blocked')).toBe(true)
    expect(JSON.stringify(result)).not.toContain('Crater')
    expect(writes).toHaveLength(0)
  })

  it('a partial failure is reported as incomplete, never as success', async () => {
    state.failArticle = true
    const result = await applyLinkedReveal(ctx, gm)
    expect(result.map((t) => t.state)).toEqual(['revealed', 'failed'])
    expect(linkedRevealComplete(result)).toBe(false)
    // A retry after the fault clears finishes the job and does not redo the map.
    state.failArticle = false
    writes.length = 0
    const retry = await applyLinkedReveal(ctx, gm)
    expect(retry.map((t) => t.state)).toEqual(['already-visible', 'revealed'])
    expect(linkedRevealComplete(retry)).toBe(true)
  })

  it('an article whose record is private is reported as still private', async () => {
    state.entityVisibility = 'private'
    const result = await applyLinkedReveal(ctx, gm)
    expect(result[1]!.state).toBe('blocked')
    expect(linkedRevealComplete(result)).toBe(false)
  })

  it('an article with no override block gets one created holding only the audience', async () => {
    state.hasBlock = false
    const result = await applyLinkedReveal(ctx, gm)
    expect(result[1]!.state).toBe('revealed')
    const create = writes.find((w) => w.path === '/items/block_instances')!
    expect(create.body).toMatchObject({ entity_id: 7, block_key: 'article_override', data: { audience: { mode: 'world' } } })
  })
})


describe('pin artwork seeds an article that has none (never overwrites)', () => {
  const editor = principal('ed', { [W]: ['world.read', 'world.entity.edit'] })
  function serve(entity: Record<string, unknown>, blocks: unknown[] = [], file: Record<string, unknown> = { id: 'f1', world_id: W, type: 'image/png' }) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/items/entities/9?')) return ok(entity)
      if (url.includes('/items/block_instances')) return ok(blocks)
      if (url.includes('/files/f1')) return ok(file)
      if (init?.method === 'PATCH') return ok({})
      return ok([])
    })
  }
  const patches = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')

  it('fills an empty article image from the pin image', async () => {
    serve({ id: 9, world_id: W, image: null })
    expect(await seedArticleArtworkFromPin(9, 'f1', editor, W)).toBe('seeded')
    expect(patches()).toHaveLength(1)
    expect(String(patches()[0]![0])).toContain('/items/entities/9')
    expect(JSON.parse(String((patches()[0]![1] as RequestInit).body))).toEqual({ image: 'f1' })
  })
  it('never overwrites existing article art (entity image or block image)', async () => {
    serve({ id: 9, world_id: W, image: 'other' })
    expect(await seedArticleArtworkFromPin(9, 'f1', editor, W)).toBe('article-has-art')
    serve({ id: 9, world_id: W, image: null }, [{ id: 1, data: { image: 'blockimg' } }])
    expect(await seedArticleArtworkFromPin(9, 'f1', editor, W)).toBe('article-has-art')
    expect(patches()).toHaveLength(0)
  })
  it('does nothing without entity-edit authority, for another World\'s file, or a non-image', async () => {
    serve({ id: 9, world_id: W, image: null })
    expect(await seedArticleArtworkFromPin(9, 'f1', player, W)).toBe('no-permission')
    serve({ id: 9, world_id: W, image: null }, [], { id: 'f1', world_id: '99', type: 'image/png' })
    await seedArticleArtworkFromPin(9, 'f1', editor, W)
    serve({ id: 9, world_id: W, image: null }, [], { id: 'f1', world_id: W, type: 'application/pdf' })
    await seedArticleArtworkFromPin(9, 'f1', editor, W)
    expect(patches()).toHaveLength(0)
  })

  it('reports a failed article write as an outcome instead of throwing (the pin is already saved)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return { ok: false, status: 500, text: async () => '{"errors":[{"message":"boom"}]}' }
      if (url.includes('/items/entities/9?')) return ok({ id: 9, world_id: W, image: null })
      if (url.includes('/files/f1')) return ok({ id: 'f1', world_id: W, type: 'image/png' })
      return ok([])
    })
    await expect(seedArticleArtworkFromPin(9, 'f1', editor, W)).resolves.toBe('failed')
  })
})
