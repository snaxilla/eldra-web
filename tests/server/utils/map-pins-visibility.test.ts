// READ-VISIBILITY POLICY pass, Round F boundary-review correction. Traced:
// a pin's linked entity used to be previewed (title/summary/image, used
// as the pin's own display fallback) with NO visibility check -- any
// World member could see a private entity's title through a pin that
// links to it, even though the entity itself would be denied by
// entities.get.ts/entities/[entityId].get.ts directly. These tests cover
// the fix in server/utils/map-pins.ts's `loadEntityPreview`/`resolvePin`.
// Mocks global `fetch` directly, matching this repo's own established
// convention for files using a local `dxFetch` helper (see
// tests/server/utils/entity-factory.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

const fetchMock = vi.fn()

// `map-pins.ts` calls Nitro's auto-imported `createError` (see
// entity-relationships.ts's own identical, unstubbed convention at
// runtime) -- outside a running Nitro server this global does not exist,
// so it is stubbed the same way every route-level `.auth.test.ts` in this
// pass already stubs it.
vi.hoisted(() => Object.assign(globalThis as any, {
  createError: (input: { statusCode: number; statusMessage?: string }) =>
    Object.assign(new Error(input.statusMessage || `Error ${input.statusCode}`), input)
}))

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const WORLD_ID = '5'

// Player World Map pass: `listPinsForMap` now takes the map's own
// MapVisibilityInfo as a required third argument (it filters each pin
// through `isPinReadable`, which needs it). None of these tests are about
// a pin's OWN visibility (that is covered in map-visibility.test.ts and
// map-pins-own-visibility.test.ts) -- every mocked pin row here has no
// `visibility` field at all, so it reads as legacy-null/'world' regardless
// of this map's own value, and a fully-readable (visibility: null) map
// keeps every one of these pre-existing linked-entity assertions
// unchanged.
const MAP_INFO = { id: 'map-1', worldId: WORLD_ID, visibility: null, layerVisibility: null, pinDefaultVisibility: null }

function jsonResponse(data: any) {
  return { ok: true, status: 200, text: async () => JSON.stringify({ data }) }
}

// One pin (id 1) linking to a private, unowned entity (a GM's secret
// location marker) and one Directus `/items/entities/:id` + block_instances
// read per linked entity, matching map-pins.ts's own request shape.
function mockPinsAndEntity(entityOverrides: Partial<{ visibility: string | null; owner_account_id: string | null }> = {}) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.includes('/items/map_pins?')) {
      return jsonResponse([{ id: '1', map_id: 'map-1', entity_id: 42, title: '', inherit_from_entity: true }])
    }
    if (url.includes('/items/entities/42')) {
      return jsonResponse({
        id: 42,
        world_id: Number(WORLD_ID),
        title: 'The Hidden Vault',
        summary: 'A secret the GM has not revealed yet.',
        visibility: 'private',
        owner_account_id: null,
        ...entityOverrides
      })
    }
    if (url.includes('/items/block_instances')) {
      return jsonResponse([])
    }
    return jsonResponse([])
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

const { listPinsForMap, createPin, updatePin } = await import('../../../server/utils/map-pins')

// A real Worldbuilder capability set (per WORLD_ROLE_CAPABILITIES,
// authorization.ts): holds `world.map.edit` (so it may create/update
// pins) but NOT `world.character.edit_any` -- it must not be able to
// read another account's private entity merely because it may edit maps.
const WORLDBUILDER_CAPS: WorldCapability[] = ['world.read', 'world.map.edit', 'world.entity.edit', 'world.entity.create']
const GM_CAPS: WorldCapability[] = ['world.read', 'world.map.edit', 'world.character.edit_any']

describe('listPinsForMap -- linked-entity visibility filtering', () => {
  it('a private, unowned linked entity\'s title/summary never reach an ordinary Player\'s pin preview', async () => {
    mockPinsAndEntity()
    const player = principal('acct-1', { [WORLD_ID]: ['world.read'] })

    const [pin] = await listPinsForMap('map-1', player, MAP_INFO)

    expect(pin.entity).toBeNull()
    expect(pin.hasLinkedEntity).toBe(false)
    expect(pin.resolvedTitle).toBe('Untitled Pin')
    expect(pin.resolvedSummary).toBeNull()
  })

  it('the SAME private linked entity IS previewed for the World Owner/GM', async () => {
    mockPinsAndEntity()
    const gm = principal('acct-gm', { [WORLD_ID]: ['world.read', 'world.character.edit_any'] })

    const [pin] = await listPinsForMap('map-1', gm, MAP_INFO)

    expect(pin.entity?.title).toBe('The Hidden Vault')
    expect(pin.hasLinkedEntity).toBe(true)
    expect(pin.resolvedTitle).toBe('The Hidden Vault')
  })

  it('a world-visible linked entity is previewed for any member, including Observer', async () => {
    mockPinsAndEntity({ visibility: 'world', owner_account_id: null })
    const observer = principal('acct-1', { [WORLD_ID]: ['world.read'] })

    const [pin] = await listPinsForMap('map-1', observer, MAP_INFO)

    expect(pin.entity?.title).toBe('The Hidden Vault')
  })

  it('a private entity OWNED by the requesting Player is previewed for them', async () => {
    mockPinsAndEntity({ visibility: 'private', owner_account_id: 'acct-1' })
    const owner = principal('acct-1', { [WORLD_ID]: ['world.read', 'world.character.edit_own'] })

    const [pin] = await listPinsForMap('map-1', owner, MAP_INFO)

    expect(pin.entity?.title).toBe('The Hidden Vault')
  })

  it('a Worldbuilder (world.map.edit, NOT world.character.edit_any) does NOT see another account\'s private, unowned linked entity either -- editing authority is not read authority', async () => {
    mockPinsAndEntity()
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })

    const [pin] = await listPinsForMap('map-1', worldbuilder, MAP_INFO)

    expect(pin.entity).toBeNull()
    expect(pin.hasLinkedEntity).toBe(false)
  })
})

// Round F FOLLOW-UP CORRECTION -- `createPin`/`updatePin` used to pass
// `null` to `resolvePin`, justified by "the caller already holds
// `world.map.edit`." That conflicted with the approved policy: an edit
// capability authorizes editing a PIN, never reading a DIFFERENT record
// (the linked entity). These tests use a REAL Worldbuilder capability set
// (can edit pins, cannot read another account's private entity) against
// a REAL GM capability set, covering both create and update.
describe('createPin -- the newly-linked entity is validated against the ACTING principal, not assumed readable from edit authority', () => {
  const POST_ENTITY_ID = 42

  function mockEntityAndCreate(entityOverrides: Partial<{ visibility: string | null; owner_account_id: string | null }> = {}) {
    const postCalls: any[] = []
    fetchMock.mockImplementation(async (url: string, options: any = {}) => {
      if (url.includes('/items/map_pins') && (options.method || 'GET') === 'POST') {
        postCalls.push(JSON.parse(String(options.body)))
        return jsonResponse({ id: '1', map_id: 'map-1', entity_id: POST_ENTITY_ID, title: '', inherit_from_entity: true })
      }
      if (url.includes(`/items/entities/${POST_ENTITY_ID}`)) {
        return jsonResponse({
          id: POST_ENTITY_ID,
          world_id: Number(WORLD_ID),
          title: 'The Hidden Vault',
          visibility: 'private',
          owner_account_id: 'acct-someone-else',
          ...entityOverrides
        })
      }
      return jsonResponse([])
    })
    return postCalls
  }

  it('a Worldbuilder attempting to link another account\'s private entity is rejected BEFORE persistence -- no POST is ever sent', async () => {
    const postCalls = mockEntityAndCreate()
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })

    await expect(createPin({ mapId: 'map-1', title: '', x: 0, y: 0, entityId: POST_ENTITY_ID }, worldbuilder))
      .rejects.toMatchObject({ statusCode: 404 })
    expect(postCalls).toHaveLength(0)
  })

  it('the World Owner/GM linking the SAME private entity succeeds, with the preview included in the response', async () => {
    mockEntityAndCreate()
    const gm = principal('acct-gm', { [WORLD_ID]: GM_CAPS })

    const pin = await createPin({ mapId: 'map-1', title: '', x: 0, y: 0, entityId: POST_ENTITY_ID }, gm)

    expect(pin.entity?.title).toBe('The Hidden Vault')
  })

  it('a Worldbuilder linking a World-visible entity succeeds -- the rejection is about visibility, not about being a Worldbuilder', async () => {
    mockEntityAndCreate({ visibility: 'world', owner_account_id: null })
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })

    const pin = await createPin({ mapId: 'map-1', title: '', x: 0, y: 0, entityId: POST_ENTITY_ID }, worldbuilder)

    expect(pin.entity?.title).toBe('The Hidden Vault')
  })
})

describe('updatePin -- the SAME policy on update, without disturbing an existing, untouched link', () => {
  const EXISTING_ENTITY_ID = 42
  const NEW_ENTITY_ID = 43

  function mockEntitiesAndPatch(opts: {
    existing?: Partial<{ visibility: string | null; owner_account_id: string | null }>
    newEntity?: Partial<{ visibility: string | null; owner_account_id: string | null }>
  } = {}) {
    const patchCalls: any[] = []
    fetchMock.mockImplementation(async (url: string, options: any = {}) => {
      if (url.includes('/items/map_pins/1') && (options.method || 'GET') === 'PATCH') {
        const body = JSON.parse(String(options.body))
        patchCalls.push(body)
        return jsonResponse({
          id: '1',
          map_id: 'map-1',
          // The resolved entity_id reflects whatever the PATCH body sent,
          // or the pre-existing one if entity_id was never in the body --
          // mirroring Directus's own "unspecified fields are unchanged"
          // PATCH semantics.
          entity_id: 'entity_id' in body ? body.entity_id : EXISTING_ENTITY_ID,
          title: '',
          inherit_from_entity: true
        })
      }
      if (url.includes(`/items/entities/${EXISTING_ENTITY_ID}`)) {
        return jsonResponse({
          id: EXISTING_ENTITY_ID,
          world_id: Number(WORLD_ID),
          title: 'The Hidden Vault',
          visibility: 'private',
          owner_account_id: 'acct-someone-else',
          ...opts.existing
        })
      }
      if (url.includes(`/items/entities/${NEW_ENTITY_ID}`)) {
        return jsonResponse({
          id: NEW_ENTITY_ID,
          world_id: Number(WORLD_ID),
          title: 'Another Private Secret',
          visibility: 'private',
          owner_account_id: 'acct-someone-else',
          ...opts.newEntity
        })
      }
      return jsonResponse([])
    })
    return patchCalls
  }

  it('editing an UNRELATED field (title) on a pin whose EXISTING link has since become unreadable: the edit succeeds, entity_id is never sent, and the response omits the preview', async () => {
    const patchCalls = mockEntitiesAndPatch()
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })

    const pin = await updatePin('1', { title: 'Renamed Pin' }, worldbuilder)

    expect(patchCalls).toHaveLength(1)
    expect('entity_id' in patchCalls[0]).toBe(false) // relationship untouched, never even sent
    expect(pin.entity).toBeNull() // preview omitted
    expect(pin.hasLinkedEntity).toBe(false)
  })

  it('a Worldbuilder attempting to RE-LINK the pin to a DIFFERENT private entity is rejected BEFORE persistence -- no PATCH is ever sent', async () => {
    const patchCalls = mockEntitiesAndPatch()
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })

    await expect(updatePin('1', { entityId: NEW_ENTITY_ID }, worldbuilder))
      .rejects.toMatchObject({ statusCode: 404 })
    expect(patchCalls).toHaveLength(0)
  })

  it('the World Owner/GM performing the SAME re-link succeeds, with the new entity\'s preview included', async () => {
    mockEntitiesAndPatch()
    const gm = principal('acct-gm', { [WORLD_ID]: GM_CAPS })

    const pin = await updatePin('1', { entityId: NEW_ENTITY_ID }, gm)

    expect(pin.entity?.title).toBe('Another Private Secret')
  })

  it('explicitly UNLINKING (entityId: null) needs no readability check and always succeeds', async () => {
    const patchCalls = mockEntitiesAndPatch()
    const worldbuilder = principal('acct-wb', { [WORLD_ID]: WORLDBUILDER_CAPS })

    const pin = await updatePin('1', { entityId: null }, worldbuilder)

    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0].entity_id).toBeNull()
    expect(pin.entity).toBeNull()
  })
})
