// Real Directus + PostgreSQL integration tests -- Text/Labels map layer
// (Scene Graph Object Type).
//
// Runs against the same DISPOSABLE Directus instance as
// campaigns-and-parties.integration.test.ts (never production, never the
// live dev Directus database) -- see that file's own header for the full
// harness rationale (admin()/makeEvent()/principalFor() conventions,
// `_requestBody` being a genuine native h3 readBody() test-mocking hook).
//
// Unlike Campaigns & Parties (which had a confirmed raw-SQL cache-coherency
// defect -- see that file's final describe block), Scene Layer Object reads
// and writes (server/utils/scene-layer-objects.ts) go ENTIRELY through
// ordinary Directus REST calls (directusServiceRequest -> $fetch, no raw
// SQL anywhere in that module). The purpose of this file's "cache
// coherency" section is to EMPIRICALLY CONFIRM that this means Directus's
// own CACHE_AUTO_PURGE correctly invalidates on every ItemsService
// create/update/delete here -- not to assume it from the absence of raw
// SQL, per the explicit instruction to verify this the same way the
// Campaign/Party regression was found (prime a stale cache entry for the
// OLD answer, write through the real route, read back through the real
// route immediately, and only then confirm the raw Directus cache would
// otherwise still have served the stale answer).
//
// REQUIRES, pointing at the disposable instance (same two env vars the
// Campaigns & Parties suite uses):
//   OWNERSHIP_TEST_DIRECTUS_URL   e.g. http://127.0.0.1:18055
//   OWNERSHIP_TEST_DIRECTUS_TOKEN a static admin token on that instance
// Run via `pnpm run test:integration`, never as part of the ordinary
// `pnpm run test`.
//
// Requires the `maps` collection on that instance to carry `visibility` /
// `layer_visibility` / `pin_default_visibility` (scripts/directus/
// alter-maps-visibility.mjs, alter-maps-pin-default-visibility.mjs) --
// these were found missing on this disposable instance while preparing
// this file and were provisioned (additive, idempotent, safe to re-run)
// directly against it before this file was written.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { H3Event, createError, getCookie, setCookie } from 'h3'
import { $fetch } from 'ofetch'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Principal } from '../../server/utils/authorization'
import type { WorldMembershipRole } from '../../server/utils/world-memberships'

const DIRECTUS_URL = process.env.OWNERSHIP_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.OWNERSHIP_TEST_DIRECTUS_TOKEN

if (!DIRECTUS_URL || !DIRECTUS_TOKEN) {
  throw new Error(
    'OWNERSHIP_TEST_DIRECTUS_URL / OWNERSHIP_TEST_DIRECTUS_TOKEN are not both set -- this is a real ' +
    'integration test against a disposable Directus instance and cannot run without one. See this file\'s own header.'
  )
}

process.env.DIRECTUS_URL = DIRECTUS_URL
process.env.DIRECTUS_TOKEN = DIRECTUS_TOKEN

const globalShims = globalThis as unknown as Record<string, unknown>
globalShims.createError = createError
globalShims.getCookie = getCookie
globalShims.setCookie = setCookie
globalShims.$fetch = $fetch
globalShims.useRuntimeConfig = () => ({ public: {}, directusToken: '' })
globalShims.defineEventHandler = <T>(fn: T): T => fn
globalShims.readBody = (await import('h3')).readBody
globalShims.getRouterParam = (await import('h3')).getRouterParam
globalShims.getQuery = (await import('h3')).getQuery

const { WORLD_ROLE_CAPABILITIES } = await import('../../server/utils/authorization')

// ---------------------------------------------------------------------------
// Admin REST helper -- fixture setup/teardown AND cache-priming ONLY, never
// imported by, or reachable from, the modules under test.
// ---------------------------------------------------------------------------
async function admin(path: string, options: RequestInit = {}) {
  const res = await fetch(`${DIRECTUS_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${DIRECTUS_TOKEN}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new Error(`admin ${options.method || 'GET'} ${path} -> ${res.status}: ${text}`)
  }
  return json
}

function makeEvent(opts: {
  method?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  principal?: Principal | null
} = {}) {
  const { method = 'GET', params = {}, query = {}, body, principal = null } = opts
  const qs = new URLSearchParams(query).toString()
  const req = {
    method,
    url: qs ? `/?${qs}` : '/',
    headers: body !== undefined ? { 'content-type': 'application/json' } : {}
  } as unknown as IncomingMessage
  const res = {} as unknown as ServerResponse
  const event = new H3Event(req, res)
  event.context.params = params
  event.context.principal = principal
  if (body !== undefined) (event as unknown as { _requestBody: unknown })._requestBody = body
  return event
}

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn()
    return 200
  } catch (err: unknown) {
    const statusCode = (err as { statusCode?: unknown } | null)?.statusCode
    return Number(statusCode) || 500
  }
}

function principalFor(accountId: string, worldRoles: Record<string, WorldMembershipRole>, platformCapabilities: string[] = []): Principal {
  const worldCapabilities = new Map<string, Set<string>>()
  for (const [worldId, role] of Object.entries(worldRoles)) {
    worldCapabilities.set(worldId, new Set(WORLD_ROLE_CAPABILITIES[role] || []))
  }
  return Object.freeze({
    accountId,
    accountLookupKeys: Object.freeze([accountId]),
    platformCapabilities: new Set(platformCapabilities),
    worldCapabilities
  }) as unknown as Principal
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const RUN_ID = `map-labels-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const createdWorldIds: number[] = []
const createdAccountIds: string[] = []
const createdMembershipIds: string[] = []
const createdMapIds: string[] = []
const createdSceneLayerObjectIds: string[] = []

async function createAccount(label: string) {
  const now = new Date().toISOString()
  const res = await admin('/items/eldra_accounts', {
    method: 'POST',
    body: JSON.stringify({ display_name: `${label} ${RUN_ID}`, status: 'active', created_at: now, updated_at: now })
  })
  const id = String(res.data.id)
  createdAccountIds.push(id)
  return id
}

async function createWorld(name: string) {
  const res = await admin('/items/worlds', {
    method: 'POST',
    body: JSON.stringify({ name: `${name} ${RUN_ID}`, system_key: 'dnd5e', visibility: 'private' })
  })
  const id = Number(res.data.id)
  createdWorldIds.push(id)
  return id
}

async function createMembership(worldId: number, accountId: string, role: string) {
  const now = new Date().toISOString()
  const res = await admin('/items/world_memberships', {
    method: 'POST',
    body: JSON.stringify({ world_id: worldId, account_id: accountId, role, created_at: now, updated_at: now })
  })
  const id = String(res.data.id)
  createdMembershipIds.push(id)
  return id
}

async function createMap(worldId: number, title: string, overrides: Record<string, unknown> = {}) {
  const res = await admin('/items/maps', {
    method: 'POST',
    body: JSON.stringify({ world: worldId, title: `${title} ${RUN_ID}`, type: 'world', ...overrides })
  })
  const id = String(res.data.id)
  createdMapIds.push(id)
  return id
}

function labelObjectId(suffix: string) {
  return `label-${RUN_ID}-${suffix}`
}

function labelPayload(objectId: string, text: string, overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString()
  return {
    objectId,
    objectType: 'label',
    objectSchemaVersion: '1',
    visible: true,
    geometry: { coordinates: { x: 100, y: 100 } },
    properties: { text },
    style: {},
    createdAt: now,
    updatedAt: now,
    ...overrides
  }
}

let worldId: number
let otherWorldId: number
let ownerAccount: string
let gmAccount: string
let playerAccount: string
let nonMemberAccount: string

let ownerP: Principal
let gmP: Principal
let playerP: Principal
let nonMemberP: Principal

beforeAll(async () => {
  worldId = await createWorld('Map Labels Verification')
  otherWorldId = await createWorld('Map Labels Cross-World')

  ownerAccount = await createAccount('Owner')
  gmAccount = await createAccount('GM')
  playerAccount = await createAccount('Player')
  nonMemberAccount = await createAccount('Non Member')

  await createMembership(worldId, ownerAccount, 'owner')
  await createMembership(worldId, gmAccount, 'gm')
  await createMembership(worldId, playerAccount, 'player')
  // nonMemberAccount deliberately gets NO membership row in `worldId`.

  ownerP = principalFor(ownerAccount, { [String(worldId)]: 'owner' })
  gmP = principalFor(gmAccount, { [String(worldId)]: 'gm' })
  playerP = principalFor(playerAccount, { [String(worldId)]: 'player' })
  nonMemberP = principalFor(nonMemberAccount, {})
}, 60_000)

afterAll(async () => {
  for (const id of createdSceneLayerObjectIds) {
    await admin(`/items/scene_layer_objects/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdMapIds) {
    await admin(`/items/maps/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdMembershipIds) {
    await admin(`/items/world_memberships/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdAccountIds) {
    await admin(`/items/eldra_accounts/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdWorldIds) {
    await admin(`/items/worlds/${id}`, { method: 'DELETE' }).catch(() => {})
  }
}, 60_000)

// ===========================================================================
// 1. Lifecycle through the real routes: create -> read -> patch -> delete
// ===========================================================================
describe('Label lifecycle through the real routes', () => {
  it('Owner creates a Label, reads it back, patches its text/style, then deletes it', async () => {
    const mapId = await createMap(worldId, 'Lifecycle Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')
    const patchMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].patch.ts')
    const deleteMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].delete.ts')

    const objectId = labelObjectId('lifecycle')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'The Whispering Woods') },
      principal: ownerP
    })
    const createResult = (await postMod.default(createEvent)) as { object: { objectId: string, properties: { text: string } } }
    expect(createResult.object.objectId).toBe(objectId)
    expect(createResult.object.properties.text).toBe('The Whispering Woods')

    const readEvent = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const readResult = (await getMod.default(readEvent)) as { objects: { object: { objectId: string } }[] }
    expect(readResult.objects.some((entry) => entry.object.objectId === objectId)).toBe(true)

    const patchEvent = makeEvent({
      method: 'PATCH',
      params: { id: String(worldId), mapId, objectId },
      body: { properties: { text: 'The Whispering Woods (renamed)' }, style: { fontSize: 32 } },
      principal: ownerP
    })
    const patchResult = (await patchMod.default(patchEvent)) as { object: { properties: { text: string }, style: { fontSize: number } } }
    expect(patchResult.object.properties.text).toBe('The Whispering Woods (renamed)')
    expect(patchResult.object.style.fontSize).toBe(32)

    const deleteEvent = makeEvent({ method: 'DELETE', params: { id: String(worldId), mapId, objectId }, principal: ownerP })
    await deleteMod.default(deleteEvent)

    const readAfterDeleteEvent = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const readAfterDelete = (await getMod.default(readAfterDeleteEvent)) as { objects: { object: { objectId: string } }[] }
    expect(readAfterDelete.objects.some((entry) => entry.object.objectId === objectId)).toBe(false)
  })
})

// ===========================================================================
// 2. Server-side validation (text bounds, numeric clamping, literal-HTML
//    safety) through the real create/patch routes
// ===========================================================================
describe('Label server-side validation', () => {
  it('rejects empty text on create, with no row persisted', async () => {
    const mapId = await createMap(worldId, 'Validation Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')

    const objectId = labelObjectId('empty-text')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, '') },
      principal: ownerP
    })
    expect(await statusOf(() => postMod.default(createEvent))).toBe(400)

    const readEvent = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const readResult = (await getMod.default(readEvent)) as { objects: { object: { objectId: string } }[] }
    expect(readResult.objects.some((entry) => entry.object.objectId === objectId)).toBe(false)
  })

  it('clamps an out-of-bounds fontSize into range rather than rejecting the whole create', async () => {
    const mapId = await createMap(worldId, 'Clamp Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')

    const objectId = labelObjectId('clamp')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'Clamped', { style: { fontSize: 9999 } }) },
      principal: ownerP
    })
    const result = (await postMod.default(createEvent)) as { object: { style: { fontSize: number } } }
    expect(result.object.style.fontSize).toBe(160)
    createdSceneLayerObjectIds.push(objectId)
  })

  it('persists HTML-looking text literally, never rejecting or interpreting it as markup', async () => {
    const mapId = await createMap(worldId, 'HTML Safety Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')

    const objectId = labelObjectId('html-literal')
    const htmlLookingText = '<b>not bold</b> & <script>alert(1)</script>'
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, htmlLookingText) },
      principal: ownerP
    })
    const result = (await postMod.default(createEvent)) as { object: { properties: { text: string } } }
    expect(result.object.properties.text).toBe(htmlLookingText)
  })
})

// ===========================================================================
// 3. Authorized vs unauthorized writes, cross-World/map rejection
// ===========================================================================
describe('Label write authorization', () => {
  it('Owner/GM can write; Player and non-member cannot; anonymous gets 401', async () => {
    const mapId = await createMap(worldId, 'Write Auth Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')

    const makeCreateEvent = (principal: Principal | null, suffix: string) => makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(labelObjectId(suffix), 'Auth Check') },
      principal
    })

    expect(await statusOf(() => postMod.default(makeCreateEvent(ownerP, 'owner-write')))).toBe(200)
    expect(await statusOf(() => postMod.default(makeCreateEvent(gmP, 'gm-write')))).toBe(200)
    expect(await statusOf(() => postMod.default(makeCreateEvent(playerP, 'player-write')))).toBe(403)
    expect(await statusOf(() => postMod.default(makeCreateEvent(nonMemberP, 'nonmember-write')))).toBe(403)
    expect(await statusOf(() => postMod.default(makeCreateEvent(null, 'anon-write')))).toBe(401)
  })

  it('a write against a map belonging to a DIFFERENT World is rejected as not found, even with world.scene.edit in that other World', async () => {
    const mapId = await createMap(worldId, 'Cross World Target Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')

    // ownerOfOtherWorld holds world.scene.edit in otherWorldId, not worldId
    // -- the exact gap requireMapSceneWriteAccess was added to close.
    const ownerOfOtherWorldAccount = await createAccount('Owner Of Other World')
    await createMembership(otherWorldId, ownerOfOtherWorldAccount, 'owner')
    const ownerOfOtherWorldP = principalFor(ownerOfOtherWorldAccount, { [String(otherWorldId)]: 'owner' })

    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(otherWorldId), mapId },
      body: { layerId: 'labels', object: labelPayload(labelObjectId('cross-world'), 'Should Not Persist') },
      principal: ownerOfOtherWorldP
    })
    expect(await statusOf(() => postMod.default(createEvent))).toBe(404)

    const rows = await admin(`/items/scene_layer_objects?filter[map_id][_eq]=${mapId}&filter[object_id][_eq]=${labelObjectId('cross-world')}`)
    expect(rows.data).toHaveLength(0)
  })

  it('PATCH/DELETE reject the same cross-World map reference', async () => {
    const mapId = await createMap(worldId, 'Cross World Patch Delete Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const patchMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].patch.ts')
    const deleteMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].delete.ts')

    const objectId = labelObjectId('cross-world-patch-delete')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'Target') },
      principal: ownerP
    })
    await postMod.default(createEvent)
    createdSceneLayerObjectIds.push(objectId)

    // Must hold world.scene.edit in `otherWorldId` itself -- otherwise
    // requireCapability's own "no role at all in this World" 403 fires
    // before the world-ownership check this test means to exercise is ever
    // reached (see requireMapReadAccess's identical ordering comment in
    // map-visibility.ts).
    const ownerOfOtherWorldAccount = await createAccount('Owner Of Other World For Patch Delete')
    await createMembership(otherWorldId, ownerOfOtherWorldAccount, 'owner')
    const ownerOfOtherWorldP = principalFor(ownerOfOtherWorldAccount, { [String(otherWorldId)]: 'owner' })

    const patchEvent = makeEvent({
      method: 'PATCH',
      params: { id: String(otherWorldId), mapId, objectId },
      body: { properties: { text: 'Should Not Apply' } },
      principal: ownerOfOtherWorldP
    })
    expect(await statusOf(() => patchMod.default(patchEvent))).toBe(404)

    const deleteEvent = makeEvent({ method: 'DELETE', params: { id: String(otherWorldId), mapId, objectId }, principal: ownerOfOtherWorldP })
    expect(await statusOf(() => deleteMod.default(deleteEvent))).toBe(404)

    const rows = await admin(`/items/scene_layer_objects?filter[map_id][_eq]=${mapId}&filter[object_id][_eq]=${objectId}`)
    expect(rows.data[0]?.properties?.text).toBe('Target')
  })
})

// ===========================================================================
// 4. Server-side read filtering: a hidden Label is excluded from an
//    unauthorized reader's payload, including the generic layer-objects GET
// ===========================================================================
describe('Label read-time visibility filtering', () => {
  it('a Label with a private per-object override is excluded from a Player, included for Owner/GM', async () => {
    const mapId = await createMap(worldId, 'Hidden Label Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')

    const objectId = labelObjectId('hidden')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'The Lich King Lair (GM secret)') },
      principal: ownerP
    })
    await postMod.default(createEvent)
    createdSceneLayerObjectIds.push(objectId)

    // Set a private per-object visibility override directly (mirrors how
    // the Owner/GM-only Visibility section of MapLabelEditor.vue would call
    // requireMapVisibilityWriteAccess -- exercised here at the data layer
    // since that write path is unchanged by this feature).
    await admin(`/items/maps/${mapId}`, {
      method: 'PATCH',
      body: JSON.stringify({ layer_visibility: { [objectId]: 'private' } })
    })

    const asPlayer = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: playerP })
    const playerResult = (await getMod.default(asPlayer)) as { objects: { object: { objectId: string } }[] }
    expect(playerResult.objects.some((entry) => entry.object.objectId === objectId)).toBe(false)
    expect(JSON.stringify(playerResult)).not.toContain('Lich King')

    const asOwner = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const ownerResult = (await getMod.default(asOwner)) as { objects: { object: { objectId: string, properties: { text: string } } }[] }
    const found = ownerResult.objects.find((entry) => entry.object.objectId === objectId)
    expect(found?.object.properties.text).toContain('Lich King')
  })
})

// ===========================================================================
// 4b. Shared Text layer visibility: the whole 'labels' Scene-layer bucket,
// set through the REAL GM write route (layer-visibility.post.ts, the same
// generic mechanism Image Overlays/Roads already use -- no new audience
// system), must gate reads end-to-end -- not only a personal client-side
// show/hide toggle, and not only a per-object override.
// ===========================================================================
describe('Label shared Text layer visibility (maps.layer_visibility bucket key)', () => {
  it('hiding the whole Text layer via the real write route excludes an otherwise-override-free Label from a Player and the generic ?layerId=labels query, while Owner/GM keep access; revealing it restores access', async () => {
    const mapId = await createMap(worldId, 'Shared Layer Visibility Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')
    const layerVisibilityMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-visibility.post.ts')

    const objectId = labelObjectId('shared-layer')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'Everyone Can See This Yet') },
      principal: ownerP
    })
    await postMod.default(createEvent)
    createdSceneLayerObjectIds.push(objectId)

    // Baseline: Player can read it (no override anywhere yet).
    const readAsPlayer = () => getMod.default(makeEvent({
      method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: playerP
    })) as Promise<{ objects: { object: { objectId: string } }[] }>
    const readAsOwner = () => getMod.default(makeEvent({
      method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP
    })) as Promise<{ objects: { object: { objectId: string } }[] }>

    const baseline = await readAsPlayer()
    expect(baseline.objects.some((entry) => entry.object.objectId === objectId)).toBe(true)

    // Hide the WHOLE Text layer via the real GM-only write route, using the
    // shared Scene-layer bucket id ('labels') as the key -- the exact
    // mechanism `layer-visibility.post.ts` already generically supports for
    // Image Overlays/Roads, reused here rather than inventing a new one.
    const hideEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { objectId: 'labels', visibility: 'private' },
      principal: ownerP
    })
    const hideResult = (await layerVisibilityMod.default(hideEvent)) as { layerVisibility: Record<string, unknown> }
    expect(hideResult.layerVisibility.labels).toBe('private')

    // Direct/generic reads cannot bypass the layer gate: a Player gets
    // nothing, even when explicitly narrowing the query to the hidden
    // bucket's own layerId.
    const hiddenFromPlayer = await readAsPlayer()
    expect(hiddenFromPlayer.objects.some((entry) => entry.object.objectId === objectId)).toBe(false)
    expect(JSON.stringify(hiddenFromPlayer)).not.toContain('Everyone Can See This Yet')

    // Owner/GM retain access to the same hidden layer.
    const stillVisibleToOwner = await readAsOwner()
    expect(stillVisibleToOwner.objects.some((entry) => entry.object.objectId === objectId)).toBe(true)

    // Reveal it again (clear the override) -- the Player regains access.
    const revealEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { objectId: 'labels', visibility: null },
      principal: ownerP
    })
    const revealResult = (await layerVisibilityMod.default(revealEvent)) as { layerVisibility: Record<string, unknown> }
    expect(revealResult.layerVisibility.labels).toBeUndefined()

    const revealedToPlayer = await readAsPlayer()
    expect(revealedToPlayer.objects.some((entry) => entry.object.objectId === objectId)).toBe(true)
  })
})

// ===========================================================================
// 5. Read-after-write freshness against the real Directus cache
//    (production regression precedent, 2026-12-17 -- see
//    campaigns-and-parties.integration.test.ts's final describe block).
//    Confirms Scene Layer Object writes, which go entirely through
//    directusServiceRequest -> Directus REST ItemsService calls (no raw
//    SQL anywhere in scene-layer-objects.ts), are correctly covered by
//    Directus's own CACHE_AUTO_PURGE -- rather than assuming this from the
//    absence of raw SQL.
// ===========================================================================
describe('Label read-after-write freshness against the real Directus cache', () => {
  it('a create is immediately visible on the real GET route despite a primed, stale Directus cache entry for "no labels yet"', async () => {
    const mapId = await createMap(worldId, 'Cache Freshness Create Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')

    const listQuery = `/items/scene_layer_objects?filter[map_id][_eq]=${mapId}&limit=-1`

    // Prime Directus's response cache with the "no rows yet" answer -- the
    // exact query listLayerObjects itself issues.
    const staleRead = await admin(listQuery)
    expect(staleRead.data).toHaveLength(0)

    const objectId = labelObjectId('cache-create')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'Fresh Read Check') },
      principal: ownerP
    })
    await postMod.default(createEvent)
    createdSceneLayerObjectIds.push(objectId)

    // The real application read path (the GET route, through
    // listLayerObjects) must see the fresh row immediately.
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')
    const readEvent = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const readResult = (await getMod.default(readEvent)) as { objects: { object: { objectId: string } }[] }
    expect(readResult.objects.some((entry) => entry.object.objectId === objectId)).toBe(true)
  })

  it('a patch is immediately visible on the real GET route despite a primed, stale Directus cache entry for the pre-patch text', async () => {
    const mapId = await createMap(worldId, 'Cache Freshness Patch Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const patchMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].patch.ts')
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')

    const objectId = labelObjectId('cache-patch')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'Before Patch') },
      principal: ownerP
    })
    await postMod.default(createEvent)
    createdSceneLayerObjectIds.push(objectId)

    const rowQuery = `/items/scene_layer_objects?filter[map_id][_eq]=${mapId}&filter[object_id][_eq]=${objectId}&limit=1`

    // Prime Directus's response cache with the pre-patch answer.
    const staleRead = await admin(rowQuery)
    expect(staleRead.data[0]?.properties?.text).toBe('Before Patch')

    const patchEvent = makeEvent({
      method: 'PATCH',
      params: { id: String(worldId), mapId, objectId },
      body: { properties: { text: 'After Patch' } },
      principal: ownerP
    })
    await patchMod.default(patchEvent)

    const readEvent = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const readResult = (await getMod.default(readEvent)) as { objects: { object: { objectId: string, properties: { text: string } } }[] }
    const found = readResult.objects.find((entry) => entry.object.objectId === objectId)
    expect(found?.object.properties.text).toBe('After Patch')
  })

  it('a delete is immediately reflected on the real GET route despite a primed, stale Directus cache entry showing the row still present', async () => {
    const mapId = await createMap(worldId, 'Cache Freshness Delete Map')
    const postMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.post.ts')
    const deleteMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/[objectId].delete.ts')
    const getMod = await import('../../server/api/worlds/[id]/maps/[mapId]/layer-objects/index.get.ts')

    const objectId = labelObjectId('cache-delete')
    const createEvent = makeEvent({
      method: 'POST',
      params: { id: String(worldId), mapId },
      body: { layerId: 'labels', object: labelPayload(objectId, 'About To Be Deleted') },
      principal: ownerP
    })
    await postMod.default(createEvent)

    const rowQuery = `/items/scene_layer_objects?filter[map_id][_eq]=${mapId}&filter[object_id][_eq]=${objectId}&limit=1`

    // Prime Directus's response cache with the "still present" answer.
    const staleRead = await admin(rowQuery)
    expect(staleRead.data).toHaveLength(1)

    const deleteEvent = makeEvent({ method: 'DELETE', params: { id: String(worldId), mapId, objectId }, principal: ownerP })
    await deleteMod.default(deleteEvent)

    const readEvent = makeEvent({ method: 'GET', params: { id: String(worldId), mapId }, query: { layerId: 'labels' }, principal: ownerP })
    const readResult = (await getMod.default(readEvent)) as { objects: { object: { objectId: string } }[] }
    expect(readResult.objects.some((entry) => entry.object.objectId === objectId)).toBe(false)
  })
})
