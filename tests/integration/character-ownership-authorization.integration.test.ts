// Real Directus + PostgreSQL integration tests -- Eldra 2.0 CHARACTER
// OWNERSHIP implementation (character-authorization.ts / Task D).
//
// Runs against a DISPOSABLE Directus instance only (a real
// directus/directus:11.12.0 instance, matching production's version) --
// never production, never the live dev Directus database. This suite
// reuses the `eldra-passa-disposable-*` pair left over from an earlier
// round (a running directus/directus:11.12.0 container with the full,
// already-migrated application schema -- worlds, entities,
// world_memberships, entity_ownership_changes, eldra_accounts,
// character_sheets, roll_events, etc. -- already applied), rather than
// self-provisioning a fresh pair: re-deriving that schema from the
// top-level legacy `create_eldra_directus_schema.sh` (which hardcodes a
// credential and URL of its own -- a separate, pre-existing finding, not
// something this file touches or relies on) plus every
// `scripts/directus/*.mjs` alter script was judged far riskier than
// reusing an already-verified disposable instance. Every fixture this
// file creates is uniquely named per test run (`RUN_ID`) and best-effort
// cleaned up in `afterAll`.
//
// WHY THIS FILE EXISTS: Eldra 2.0's character ownership slice
// (character-authorization.ts's shared `canControlCharacter` /
// `requireCharacterControlById` policy, auto-ownership on Player-created
// PCs, World-GM ownership management, and character-based roll
// authorization) has no other automated coverage -- CLAUDE.md's own
// Technical Debt section names "no automated test suite" as a standing
// gap. This proves the policy through the REAL, imported route-handler
// modules (`server/api/**`'s own `export default defineEventHandler(...)`
// functions, not a reimplementation of them) making REAL HTTP calls
// through `directusServiceRequest`/`dxFetch` to a REAL Directus instance.
//
// HARNESS. Route handlers are called directly (not through a listening
// HTTP server) via a hand-built h3 `H3Event` -- `getRouterParam` reads
// `event.context.params` and `readBody`/`readMultipartFormData` read
// `event._requestBody` (a real h3 `readRawBody` shortcut: a plain object
// is JSON-stringified, a Buffer is passed through verbatim), so both
// JSON-body and multipart-body routes work against the exact same code
// path a real request would take. `event.context.principal` is set
// directly to a hand-built `Principal` (the architecture doc's own §8.1
// data shape -- accountId + platformCapabilities + worldCapabilities +
// accountLookupKeys) rather than resolved through a real login/session,
// which deliberately bypasses the separate (unrelated, already-working,
// not in this task's scope) auth/session subsystem while still exercising
// the REAL `can()`/`requireCapability()`/`canControlCharacter()` policy
// functions and REAL Directus reads/writes. `defineEventHandler`/
// `readBody`/`createError`/`getRouterParam`/`getCookie`/`setCookie`/
// `$fetch`/`useRuntimeConfig` are shimmed onto `globalThis` with their
// REAL implementations (matching
// tests/integration/media-folders-delete-atomic.integration.test.ts's own
// precedent) so route files written against either the explicit-import
// convention or the legacy bare-Nitro-global convention both resolve
// correctly.
//
// REQUIRES, pointing at the disposable instance:
//   OWNERSHIP_TEST_DIRECTUS_URL   e.g. http://127.0.0.1:18055
//   OWNERSHIP_TEST_DIRECTUS_TOKEN a static admin token on that instance
// Run via `pnpm run test:integration`, never as part of the ordinary
// `pnpm run test`.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { H3Event, createError, getCookie, setCookie } from 'h3'
import { $fetch } from 'ofetch'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Principal } from '../../server/utils/authorization'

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

// Shimmed onto globalThis (not typed `any`) so route files written against
// either the explicit-import or legacy bare-Nitro-global convention both
// resolve correctly -- see header. `Record<string, unknown>` lets us assign
// without widening to `any`.
const globalShims = globalThis as unknown as Record<string, unknown>
globalShims.createError = createError
globalShims.getCookie = getCookie
globalShims.setCookie = setCookie
globalShims.$fetch = $fetch
globalShims.useRuntimeConfig = () => ({ public: {}, directusToken: '' })
globalShims.defineEventHandler = <T>(fn: T): T => fn
globalShims.readBody = (await import('h3')).readBody
globalShims.readMultipartFormData = (await import('h3')).readMultipartFormData
globalShims.getRouterParam = (await import('h3')).getRouterParam
globalShims.getQuery = (await import('h3')).getQuery

// ---------------------------------------------------------------------------
// Admin REST helper -- fixture setup/teardown ONLY, never imported by, or
// reachable from, the modules under test.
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
  body?: unknown
  principal?: Principal | null
  contentType?: string
} = {}) {
  const { method = 'GET', params = {}, body, principal = null, contentType = 'application/json' } = opts
  const req = {
    method,
    url: '/',
    headers: body !== undefined ? { 'content-type': contentType } : {}
  } as unknown as IncomingMessage
  const res = {} as unknown as ServerResponse
  const event = new H3Event(req, res)
  event.context.params = params
  event.context.principal = principal
  if (body !== undefined) (event as unknown as { _requestBody: unknown })._requestBody = body
  return event
}

function multipartBody(fields: Record<string, string>) {
  const boundary = `testboundary${Math.random().toString(36).slice(2)}`
  let body = ''
  for (const [name, value] of Object.entries(fields)) {
    body += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
  }
  body += `--${boundary}--\r\n`
  return { contentType: `multipart/form-data; boundary=${boundary}`, buffer: Buffer.from(body, 'utf8') }
}

type OwnershipChangeRecordLike = { status: string, newOwnerAccountId: string | null }
type OwnerGetResponse = { ownership: { ownerAccountId: string | null }, history: OwnershipChangeRecordLike[] }
type SheetPermissions = { isOwner: boolean, canManage: boolean, canEdit: boolean }
type SheetPostResponse = { permissions: SheetPermissions }
type CreateCharacterResponse = { entity?: { id: string | number }, id?: string | number }

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn()
    return 200
  } catch (err: unknown) {
    const statusCode = (err as { statusCode?: unknown } | null)?.statusCode
    return Number(statusCode) || 500
  }
}

// ---------------------------------------------------------------------------
// Principal construction -- the architecture doc's own §8.1 Principal shape,
// built directly (bypassing resolvePrincipal/login entirely, which is the
// correct boundary for this suite -- see header).
// ---------------------------------------------------------------------------
const WORLD_ROLE_CAPS: Record<string, string[]> = {
  owner: [
    'world.read', 'world.delete', 'world.transfer_ownership', 'world.member.invite',
    'world.member.assign_role', 'world.member.remove', 'world.rules.configure',
    'world.content.bind_pack', 'world.content.bind_workspace', 'world.entity.create',
    'world.entity.edit', 'world.entity.delete', 'world.homebrew.manage', 'world.map.edit',
    'world.scene.edit', 'world.timeline.edit', 'world.npc.manage', 'world.character.create',
    'world.character.edit_own', 'world.character.edit_any', 'world.character.approve',
    'world.grant.issue', 'world.roll.execute', 'world.roll.see_gm', 'world.roll.override',
    'world.session.run'
  ],
  gm: [
    'world.read', 'world.member.invite', 'world.member.assign_role', 'world.member.remove',
    'world.rules.configure', 'world.content.bind_pack', 'world.content.bind_workspace',
    'world.entity.create', 'world.entity.edit', 'world.entity.delete', 'world.homebrew.manage',
    'world.map.edit', 'world.scene.edit', 'world.timeline.edit', 'world.npc.manage',
    'world.character.create', 'world.character.edit_own', 'world.character.edit_any',
    'world.character.approve', 'world.grant.issue', 'world.roll.execute', 'world.roll.see_gm',
    'world.roll.override', 'world.session.run'
  ],
  worldbuilder: [
    'world.read', 'world.entity.create', 'world.entity.edit', 'world.entity.delete',
    'world.homebrew.manage', 'world.map.edit', 'world.scene.edit', 'world.timeline.edit',
    'world.npc.manage'
  ],
  player: ['world.read', 'world.character.create', 'world.character.edit_own', 'world.roll.execute'],
  observer: ['world.read']
}

function principalFor(accountId: string, worldRoles: Record<string, string>, platformCapabilities: string[] = []): Principal {
  const worldCapabilities = new Map<string, Set<string>>()
  for (const [worldId, role] of Object.entries(worldRoles)) {
    worldCapabilities.set(worldId, new Set(WORLD_ROLE_CAPS[role] || []))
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
const RUN_ID = `taskd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const createdWorldIds: number[] = []
const createdAccountIds: string[] = []
const createdEntityIds: number[] = []
const createdMembershipIds: string[] = []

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

async function removeMembership(id: string) {
  await admin(`/items/world_memberships/${id}`, { method: 'DELETE' })
}

async function createEntity(worldId: number, entityType: string, title: string, ownerAccountId: string | null, visibility = 'world') {
  const res = await admin('/items/entities', {
    method: 'POST',
    body: JSON.stringify({
      world_id: worldId,
      entity_type: entityType,
      title: `${title} ${RUN_ID}`,
      status: 'published',
      visibility,
      owner_account_id: ownerAccountId
    })
  })
  const id = Number(res.data.id)
  createdEntityIds.push(id)
  return id
}

let worldId: number
let otherWorldId: number
let ownerAccount: string
let gmAccount: string
let playerAAccount: string
let playerBAccount: string
let worldbuilderAccount: string
let nonMemberAccount: string

let pcOwnedByA: number
let pcOwnedByB: number
let unassignedPc: number
let npc: number
let crossWorldPcOwnedByA: number
let privatePcOwnedByA: number

let ownerP: Principal
let gmP: Principal
let playerAP: Principal
let playerBP: Principal
let worldbuilderP: Principal
let nonMemberP: Principal
let otherWorldOnlyP: Principal

let testPackageId: string
let builderClassEntityId: number
let builderSpeciesEntityId: number

beforeAll(async () => {
  worldId = await createWorld('Task D Ownership Verification')
  otherWorldId = await createWorld('Task D Cross-World')

  ownerAccount = await createAccount('Owner')
  gmAccount = await createAccount('GM')
  playerAAccount = await createAccount('Player A')
  playerBAccount = await createAccount('Player B')
  worldbuilderAccount = await createAccount('Worldbuilder')
  nonMemberAccount = await createAccount('Non Member')

  await createMembership(worldId, ownerAccount, 'owner')
  await createMembership(worldId, gmAccount, 'gm')
  await createMembership(worldId, playerAAccount, 'player')
  await createMembership(worldId, playerBAccount, 'player')
  await createMembership(worldId, worldbuilderAccount, 'worldbuilder')
  // nonMemberAccount deliberately gets NO membership row in `worldId`.
  // playerAAccount additionally belongs to `otherWorldId`, for the PC
  // fixture that lives there (cross-world rejection must fire on WORLD
  // scope, not on account ownership).
  await createMembership(otherWorldId, playerAAccount, 'player')

  pcOwnedByA = await createEntity(worldId, 'pc', 'PC Owned By A', playerAAccount)
  pcOwnedByB = await createEntity(worldId, 'pc', 'PC Owned By B', playerBAccount)
  unassignedPc = await createEntity(worldId, 'pc', 'Unassigned PC', null)
  npc = await createEntity(worldId, 'npc', 'An NPC', null)
  crossWorldPcOwnedByA = await createEntity(otherWorldId, 'pc', 'Cross World PC Owned By A', playerAAccount)
  privatePcOwnedByA = await createEntity(worldId, 'pc', 'Private PC Owned By A', playerAAccount, 'private')

  // A principal whose ONLY World membership is `otherWorldId` -- distinct
  // from playerAP, which deliberately belongs to both Worlds -- so the
  // sheet/* read-gate tests can prove "member of a different World" is
  // rejected on WORLD scope, not merely "has no membership anywhere."
  const otherWorldOnlyAccount = await createAccount('Other World Only')
  await createMembership(otherWorldId, otherWorldOnlyAccount, 'player')
  otherWorldOnlyP = principalFor(otherWorldOnlyAccount, { [String(otherWorldId)]: 'player' })

  // Smallest possible bound Content Pack: three candidates (species/class/
  // background) with NO rulesFacet at all. Per RulesFacet's own documented
  // contract (content-pack-publishing.ts: "a candidate with no facet
  // presents but does not mechanise"), create-v2.post.ts's entire
  // choice/spell/equipment pipeline degrades to a no-op for a facet-less
  // selection, and creationUnresolvedDecisions only evaluates decisions
  // actually OWNED by a slug present in the real XPHB corpus -- a made-up
  // slug like this owns nothing beyond the one universal, already-
  // `implemented` language-choice decision. This is what lets a fixture
  // this small drive create-v2.post.ts through a REAL HTTP-shaped create,
  // not just the species/class/background existence check.
  const { publishContentPack } = await import('../../server/utils/content-pack-publishing')
  const { saveContentPackBinding } = await import('../../server/utils/world-content-packs')
  testPackageId = `eldra.${RUN_ID}`
  const publishResult = await publishContentPack({
    packageId: testPackageId,
    version: '1.0.0',
    title: `Task D Test Pack ${RUN_ID}`,
    license: { id: 'test-license' },
    candidates: [
      { systemKey: 'dnd5e', entityType: 'species', title: 'Test Species', slug: 'test-species', externalId: `test-species@${RUN_ID}`, provider: 'test' },
      { systemKey: 'dnd5e', entityType: 'class', title: 'Test Class', slug: 'test-class', externalId: `test-class@${RUN_ID}`, provider: 'test' },
      { systemKey: 'dnd5e', entityType: 'background', title: 'Test Background', slug: 'test-background', externalId: `test-background@${RUN_ID}`, provider: 'test' }
    ]
  })
  if (!publishResult.published) {
    throw new Error(`Failed to publish the fixture Content Pack: ${JSON.stringify(publishResult)}`)
  }
  await saveContentPackBinding(worldId, testPackageId, { version: '1.0.0', integrity: null })

  // Two ordinary World entities for builder.post.ts's V1 flow, which reads
  // species/class by entity id directly (never the Content Catalogue --
  // see create-v2.post.ts's own header on why these two routes are
  // deliberately separate pipelines). No block_instances rows are needed:
  // linkedEntityTitle/linkedEntityBlocks both degrade to ''/[] when a
  // class/species entity has none, exactly as a brand-new, undetailed
  // World entity would.
  builderClassEntityId = await createEntity(worldId, 'class', 'Test Builder Class', null)
  builderSpeciesEntityId = await createEntity(worldId, 'species', 'Test Builder Species', null)

  // The legacy sheet/* write family (e.g. sheet/inventory.post.ts) requires
  // an ACTIVE character_sheets row to already exist -- unlike sheet.vue's
  // own primary loader (sheet.post.ts), it does not lazily create one.
  // Real traffic always hits the loader first; this mirrors that.
  const { ensureCharacterSheetForEntity } = await import('../../server/utils/character-sheets')
  await ensureCharacterSheetForEntity(String(worldId), String(pcOwnedByA))
  await ensureCharacterSheetForEntity(String(worldId), String(pcOwnedByB))

  ownerP = principalFor(ownerAccount, { [String(worldId)]: 'owner' })
  gmP = principalFor(gmAccount, { [String(worldId)]: 'gm' })
  playerAP = principalFor(playerAAccount, { [String(worldId)]: 'player', [String(otherWorldId)]: 'player' })
  playerBP = principalFor(playerBAccount, { [String(worldId)]: 'player' })
  worldbuilderP = principalFor(worldbuilderAccount, { [String(worldId)]: 'worldbuilder' })
  nonMemberP = principalFor(nonMemberAccount, {})
}, 60_000)

afterAll(async () => {
  for (const id of createdMembershipIds) {
    await admin(`/items/world_memberships/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdEntityIds) {
    await admin(`/items/entities/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdAccountIds) {
    await admin(`/items/eldra_accounts/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of createdWorldIds) {
    await admin(`/items/worlds/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  if (testPackageId) {
    const bindingRows = await admin(`/items/world_content_pack_bindings?filter[package_id][_eq]=${encodeURIComponent(testPackageId)}&fields=id`).catch(() => null)
    for (const row of bindingRows?.data ?? []) {
      await admin(`/items/world_content_pack_bindings/${row.id}`, { method: 'DELETE' }).catch(() => {})
    }
    const packRows = await admin(`/items/content_packs?filter[package_id][_eq]=${encodeURIComponent(testPackageId)}&fields=id`).catch(() => null)
    for (const row of packRows?.data ?? []) {
      await admin(`/items/content_packs/${row.id}`, { method: 'DELETE' }).catch(() => {})
    }
  }
  // entity_ownership_changes rows this run wrote are intentionally left in
  // place -- they are an append-only audit history by design (see
  // character-ownership.ts's own header) and this run's World/entity ids
  // are already gone, so they are inert orphans, exactly like any other
  // deleted-character's history today.
}, 60_000)

describe('shared character-control policy (character-authorization.ts)', () => {
  it('Owner/GM retain control over every character type and ownership state', async () => {
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    for (const principal of [ownerP, gmP]) {
      for (const entityId of [pcOwnedByA, pcOwnedByB, unassignedPc, npc]) {
        await expect(requireCharacterControlById(principal, String(worldId), String(entityId))).resolves.toBeDefined()
      }
    }
  })

  it('a Player may control only the PC they own', async () => {
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    await expect(requireCharacterControlById(playerAP, String(worldId), String(pcOwnedByA))).resolves.toBeDefined()
    await expect(requireCharacterControlById(playerAP, String(worldId), String(pcOwnedByB))).rejects.toMatchObject({ statusCode: 403 })
    await expect(requireCharacterControlById(playerAP, String(worldId), String(unassignedPc))).rejects.toMatchObject({ statusCode: 403 })
    await expect(requireCharacterControlById(playerAP, String(worldId), String(npc))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('rejects a cross-World actor even when the account owns the character', async () => {
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    // playerA owns crossWorldPcOwnedByA, but it lives in otherWorldId --
    // asking under worldId must 404, not silently succeed.
    await expect(requireCharacterControlById(playerAP, String(worldId), String(crossWorldPcOwnedByA))).rejects.toMatchObject({ statusCode: 404 })
    // Asking under the CORRECT world succeeds.
    await expect(requireCharacterControlById(playerAP, String(otherWorldId), String(crossWorldPcOwnedByA))).resolves.toBeDefined()
  })

  it('Worldbuilder (privileged elsewhere) gains no character-mutation rights', async () => {
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    for (const entityId of [pcOwnedByA, pcOwnedByB, unassignedPc, npc]) {
      await expect(requireCharacterControlById(worldbuilderP, String(worldId), String(entityId))).rejects.toMatchObject({ statusCode: 403 })
    }
  })

  it('a non-member is denied (403, not a crash) and an absent principal is 401', async () => {
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    await expect(requireCharacterControlById(nonMemberP, String(worldId), String(pcOwnedByA))).rejects.toMatchObject({ statusCode: 403 })
    await expect(requireCharacterControlById(null, String(worldId), String(pcOwnedByA))).rejects.toMatchObject({ statusCode: 401 })
  })
})

describe('representative mutation routes wired to the shared policy', () => {
  it('health.put.ts: owner edits own PC, is denied on another PC', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/health.put.ts')
    const body = { currentHp: 7, temporaryHp: 0, hitDiceSpent: 0, deathSaves: { successes: 0, failures: 0 } }
    const okEvent = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(pcOwnedByA) }, body, principal: playerAP })
    await expect(mod.default(okEvent)).resolves.toMatchObject({ success: true })

    const deniedEvent = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(pcOwnedByB) }, body, principal: playerAP })
    await expect(mod.default(deniedEvent)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('inventory.put.ts: owner edits own PC, is denied on another PC', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/inventory.put.ts')
    const body = { items: [] }
    const okEvent = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(pcOwnedByA) }, body, principal: playerAP })
    await expect(mod.default(okEvent)).resolves.toBeDefined()

    const deniedEvent = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(pcOwnedByB) }, body, principal: playerAP })
    await expect(mod.default(deniedEvent)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('legacy sheet/inventory.post.ts (previously had NO ownership check at all) now gates correctly', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet/inventory.post.ts')
    const body = { name: 'Rope', quantity: 1 }
    const deniedEvent = makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByB) }, body, principal: playerAP })
    await expect(mod.default(deniedEvent)).rejects.toMatchObject({ statusCode: 403 })

    const okEvent = makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByA) }, body, principal: playerAP })
    await expect(mod.default(okEvent)).resolves.toBeDefined()
  })

  it('cast.post.ts / combat.post.ts / recovery.post.ts: the auth gate blocks acting as another PC', async () => {
    const cast = await import('../../server/api/worlds/[id]/characters/[characterId]/cast.post.ts')
    const combat = await import('../../server/api/worlds/[id]/characters/[characterId]/combat.post.ts')
    const recovery = await import('../../server/api/worlds/[id]/characters/[characterId]/recovery.post.ts')

    const deniedCast = makeEvent({ method: 'POST', params: { id: String(worldId), characterId: String(pcOwnedByB) }, body: { actionId: 'x' }, principal: playerAP })
    expect(await statusOf(() => cast.default(deniedCast))).toBe(403)

    const deniedCombat = makeEvent({ method: 'POST', params: { id: String(worldId), characterId: String(pcOwnedByB) }, body: { actionId: 'x', targetCharacterId: String(pcOwnedByA) }, principal: playerAP })
    expect(await statusOf(() => combat.default(deniedCombat))).toBe(403)

    const deniedRecovery = makeEvent({ method: 'POST', params: { id: String(worldId), characterId: String(pcOwnedByB) }, body: { type: 'heal', amount: 1 }, principal: playerAP })
    expect(await statusOf(() => recovery.default(deniedRecovery))).toBe(403)

    // The gate PASSES for the owning Player -- any later failure is a
    // separate (unrelated, pre-existing) business-logic/rules-engine
    // concern, not an authorization rejection, so this only asserts the
    // gate was not what stopped the request.
    const allowedCombat = makeEvent({ method: 'POST', params: { id: String(worldId), characterId: String(pcOwnedByA) }, body: { actionId: 'x', targetCharacterId: String(pcOwnedByB) }, principal: playerAP })
    expect(await statusOf(() => combat.default(allowedCombat))).not.toBe(403)
  })

  it('update.post.ts: a Player may rename their own PC, but may not reclassify its type', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/update.post.ts')
    const { contentType, buffer } = multipartBody({ title: 'Renamed By A', characterType: 'pc' })
    const okEvent = makeEvent({ method: 'POST', params: { id: String(worldId), characterId: String(pcOwnedByA) }, body: buffer, contentType, principal: playerAP })
    await expect(mod.default(okEvent)).resolves.toBeDefined()

    const reclass = multipartBody({ title: 'Renamed By A', characterType: 'npc' })
    const deniedEvent = makeEvent({ method: 'POST', params: { id: String(worldId), characterId: String(pcOwnedByA) }, body: reclass.buffer, contentType: reclass.contentType, principal: playerAP })
    await expect(mod.default(deniedEvent)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('index.delete.ts: owning a PC does not grant delete rights (not broadened by this task)', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/index.delete.ts')
    const event = makeEvent({ method: 'DELETE', params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: playerAP })
    await expect(mod.default(event)).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('character-based rolls (rolls/index.post.ts)', () => {
  it('a Player may roll as their own PC, not as another PC/NPC/cross-World actor; actorless rolls are unaffected', async () => {
    const mod = await import('../../server/api/worlds/[id]/rolls/index.post.ts')

    const ownRoll = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { sourceType: 'custom', expression: '1d20', actorCharacterId: String(pcOwnedByA) }, principal: playerAP })
    await expect(mod.default(ownRoll)).resolves.toBeDefined()

    const asB = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { sourceType: 'custom', expression: '1d20', actorCharacterId: String(pcOwnedByB) }, principal: playerAP })
    await expect(mod.default(asB)).rejects.toMatchObject({ statusCode: 403 })

    const asNpc = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { sourceType: 'custom', expression: '1d20', actorCharacterId: String(npc) }, principal: playerAP })
    await expect(mod.default(asNpc)).rejects.toMatchObject({ statusCode: 403 })

    const crossWorld = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { sourceType: 'custom', expression: '1d20', actorCharacterId: String(crossWorldPcOwnedByA) }, principal: playerAP })
    await expect(mod.default(crossWorld)).rejects.toMatchObject({ statusCode: 404 })

    const actorless = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { sourceType: 'custom', expression: '1d20' }, principal: playerAP })
    await expect(mod.default(actorless)).resolves.toBeDefined()

    const gmAsAnyone = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { sourceType: 'custom', expression: '1d20', actorCharacterId: String(pcOwnedByB) }, principal: gmP })
    await expect(mod.default(gmAsAnyone)).resolves.toBeDefined()
  })
})

describe('World-GM ownership management (owner.put/delete/get.ts)', () => {
  it('GM can assign, read, transfer, and unassign ownership within their own World; a Player cannot', async () => {
    const putMod = await import('../../server/api/worlds/[id]/characters/[characterId]/owner.put.ts')
    const getMod = await import('../../server/api/worlds/[id]/characters/[characterId]/owner.get.ts')
    const deleteMod = await import('../../server/api/worlds/[id]/characters/[characterId]/owner.delete.ts')

    // Player is denied management entirely.
    const playerAttempt = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(unassignedPc) }, body: { accountId: playerAAccount }, principal: playerAP })
    await expect(putMod.default(playerAttempt)).rejects.toMatchObject({ statusCode: 403 })

    // GM assigns the unassigned PC to Player A.
    const assign = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(unassignedPc) }, body: { accountId: playerAAccount }, principal: gmP })
    await expect(putMod.default(assign)).resolves.toBeDefined()

    const afterAssign = makeEvent({ method: 'GET', params: { id: String(worldId), characterId: String(unassignedPc) }, principal: gmP })
    const afterAssignResult = await getMod.default(afterAssign) as OwnerGetResponse
    expect(afterAssignResult.ownership.ownerAccountId).toBe(playerAAccount)
    expect(afterAssignResult.history.some((h) => h.status === 'completed' && h.newOwnerAccountId === playerAAccount)).toBe(true)

    // Player A now controls it; Player B still does not.
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    await expect(requireCharacterControlById(playerAP, String(worldId), String(unassignedPc))).resolves.toBeDefined()
    await expect(requireCharacterControlById(playerBP, String(worldId), String(unassignedPc))).rejects.toMatchObject({ statusCode: 403 })

    // GM transfers it to Player B -- Player A loses control, Player B gains it, on subsequent requests.
    const transfer = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(unassignedPc) }, body: { accountId: playerBAccount }, principal: gmP })
    await expect(putMod.default(transfer)).resolves.toBeDefined()
    await expect(requireCharacterControlById(playerAP, String(worldId), String(unassignedPc))).rejects.toMatchObject({ statusCode: 403 })
    await expect(requireCharacterControlById(playerBP, String(worldId), String(unassignedPc))).resolves.toBeDefined()

    // GM unassigns -- nobody but Owner/GM controls it afterward.
    const unassign = makeEvent({ method: 'DELETE', params: { id: String(worldId), characterId: String(unassignedPc) }, principal: gmP })
    await expect(deleteMod.default(unassign)).resolves.toBeDefined()
    await expect(requireCharacterControlById(playerBP, String(worldId), String(unassignedPc))).rejects.toMatchObject({ statusCode: 403 })
    await expect(requireCharacterControlById(gmP, String(worldId), String(unassignedPc))).resolves.toBeDefined()

    const finalHistory = await getMod.default(makeEvent({ method: 'GET', params: { id: String(worldId), characterId: String(unassignedPc) }, principal: gmP })) as OwnerGetResponse
    expect(finalHistory.ownership.ownerAccountId).toBeNull()
    expect(finalHistory.history.every((h) => h.status === 'completed' || h.status === 'pending' || h.status === 'failed')).toBe(true)
  })

  it('GM cannot assign ownership to an account that is not a current World member', async () => {
    const putMod = await import('../../server/api/worlds/[id]/characters/[characterId]/owner.put.ts')
    const attempt = makeEvent({ method: 'PUT', params: { id: String(worldId), characterId: String(unassignedPc) }, body: { accountId: nonMemberAccount }, principal: gmP })
    await expect(putMod.default(attempt)).rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('removing World membership revokes access despite a retained ownership reference', () => {
  it('an account removed from the World loses character control even though entities.owner_account_id still points at it', async () => {
    const tempAccount = await createAccount('Soon Removed')
    const tempMembershipId = await createMembership(worldId, tempAccount, 'player')
    const tempEntity = await createEntity(worldId, 'pc', 'Owned By Soon Removed', tempAccount)

    const beforeP = principalFor(tempAccount, { [String(worldId)]: 'player' })
    const { requireCharacterControlById } = await import('../../server/utils/character-authorization')
    await expect(requireCharacterControlById(beforeP, String(worldId), String(tempEntity))).resolves.toBeDefined()

    await removeMembership(tempMembershipId)

    // A principal re-resolved AFTER removal (this architecture has no
    // principal-level cache -- resolvePrincipal always re-reads
    // world_memberships fresh per request) carries no capabilities for
    // this World at all, even though entities.owner_account_id was never
    // touched by the removal.
    const afterP = principalFor(tempAccount, {})
    await expect(requireCharacterControlById(afterP, String(worldId), String(tempEntity))).rejects.toMatchObject({ statusCode: 403 })

    const entityRow = await admin(`/items/entities/${tempEntity}?fields=owner_account_id`)
    expect(entityRow.data.owner_account_id).toBe(tempAccount)
  })
})

describe('creation and auto-ownership', () => {
  it('create.post.ts: a Player-created PC is automatically owned by the creator, ignoring any client-supplied owner field', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create.post.ts')
    const { contentType, buffer } = multipartBody({
      title: 'Player Created PC',
      characterType: 'pc',
      // Forged ownership input -- create.post.ts accepts no owner field at
      // all, so there is nothing for this to do; it is sent purely to
      // prove the route does not pick it up from anywhere.
      owner_account_id: playerBAccount,
      ownerAccountId: playerBAccount
    })
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: buffer, contentType, principal: playerAP })
    const result = await mod.default(event) as CreateCharacterResponse
    createdEntityIds.push(Number(result.entity?.id ?? result.id))

    const row = await admin(`/items/entities/${result.entity?.id ?? result.id}?fields=owner_account_id,entity_type`)
    expect(row.data.owner_account_id).toBe(playerAAccount)
    expect(row.data.owner_account_id).not.toBe(playerBAccount)
  })

  it('create.post.ts: a GM-created PC remains unassigned', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create.post.ts')
    const { contentType, buffer } = multipartBody({ title: 'GM Created PC', characterType: 'pc' })
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: buffer, contentType, principal: gmP })
    const result = await mod.default(event) as CreateCharacterResponse
    createdEntityIds.push(Number(result.entity?.id ?? result.id))

    const row = await admin(`/items/entities/${result.entity?.id ?? result.id}?fields=owner_account_id`)
    expect(row.data.owner_account_id).toBeNull()
  })

  it('create-v2.post.ts: a Player-created PC is auto-owned by the creator via a REAL HTTP-shaped create against the bound fixture Content Pack; a forged owner field is ignored', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create-v2.post.ts')
    const body = {
      title: 'Create V2 Player PC',
      species: { packageId: testPackageId, slug: 'test-species' },
      class: { packageId: testPackageId, slug: 'test-class' },
      background: { packageId: testPackageId, slug: 'test-background' },
      // Forged ownership input -- create-v2.post.ts accepts no owner field
      // at all (its own header: "There is no owner field accepted from the
      // request body -- nothing for a client to forge"), sent purely to
      // prove the route does not pick it up from anywhere.
      owner_account_id: playerBAccount,
      ownerAccountId: playerBAccount
    }
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body, principal: playerAP })
    const result = await mod.default(event) as CreateCharacterResponse
    const createdId = Number(result.entity?.id ?? result.id)
    createdEntityIds.push(createdId)

    const row = await admin(`/items/entities/${createdId}?fields=owner_account_id,entity_type`)
    expect(row.data.entity_type).toBe('pc')
    expect(row.data.owner_account_id).toBe(playerAAccount)
    expect(row.data.owner_account_id).not.toBe(playerBAccount)
  })

  it('create-v2.post.ts: a GM-created PC remains unassigned', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create-v2.post.ts')
    const body = {
      title: 'Create V2 GM PC',
      species: { packageId: testPackageId, slug: 'test-species' },
      class: { packageId: testPackageId, slug: 'test-class' },
      background: { packageId: testPackageId, slug: 'test-background' }
    }
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body, principal: gmP })
    const result = await mod.default(event) as CreateCharacterResponse
    const createdId = Number(result.entity?.id ?? result.id)
    createdEntityIds.push(createdId)

    const row = await admin(`/items/entities/${createdId}?fields=owner_account_id`)
    expect(row.data.owner_account_id).toBeNull()
  })

  it('create-v2.post.ts: a required-input validation failure (no Species/Class/Background chosen) throws and writes no entity -- a required-ownership path can never silently report success', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create-v2.post.ts')
    const before = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { title: 'Incomplete PC' }, principal: playerAP })
    await expect(mod.default(event)).rejects.toMatchObject({ statusCode: 400 })
    const after = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    expect(Number(after.data[0].count.id)).toBe(Number(before.data[0].count.id))
  })

  it('builder.post.ts: a Player-created PC is auto-owned by the creator via a REAL HTTP-shaped create; a forged owner field is ignored', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/builder.post.ts')
    const body = {
      name: 'Builder Player PC',
      classEntityId: builderClassEntityId,
      speciesEntityId: builderSpeciesEntityId,
      owner_account_id: playerBAccount,
      ownerAccountId: playerBAccount
    }
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body, principal: playerAP })
    const result = await mod.default(event) as CreateCharacterResponse
    const createdId = Number(result.entity?.id ?? result.id)
    createdEntityIds.push(createdId)

    const row = await admin(`/items/entities/${createdId}?fields=owner_account_id,entity_type`)
    expect(row.data.entity_type).toBe('pc')
    expect(row.data.owner_account_id).toBe(playerAAccount)
    expect(row.data.owner_account_id).not.toBe(playerBAccount)
  })

  it('builder.post.ts: a GM-created PC remains unassigned', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/builder.post.ts')
    const body = { name: 'Builder GM PC', classEntityId: builderClassEntityId, speciesEntityId: builderSpeciesEntityId }
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body, principal: gmP })
    const result = await mod.default(event) as CreateCharacterResponse
    const createdId = Number(result.entity?.id ?? result.id)
    createdEntityIds.push(createdId)

    const row = await admin(`/items/entities/${createdId}?fields=owner_account_id`)
    expect(row.data.owner_account_id).toBeNull()
  })

  it('builder.post.ts: a required-input validation failure (no class/species chosen) throws and writes no entity', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/builder.post.ts')
    const before = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: { name: 'Incomplete Builder PC' }, principal: playerAP })
    await expect(mod.default(event)).rejects.toMatchObject({ statusCode: 400 })
    const after = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    expect(Number(after.data[0].count.id)).toBe(Number(before.data[0].count.id))
  })

  // --------------------------------------------------------------------
  // A REAL ownership-PERSISTENCE failure, not a request-validation one.
  // `entities.owner_account_id` is a genuine Postgres `uuid` column (no
  // FK -- confirmed via `\d entities` against the disposable instance --
  // but a real type constraint). A Player principal whose accountId is
  // not a well-formed UUID makes the SAME single `POST /items/entities`
  // call every creation path already uses (createEntityRecord for
  // create.post.ts/create-v2.post.ts; a direct dxFetch for builder.post.ts)
  // fail at the database layer specifically on the owner_account_id value
  // -- every other field in the same payload is valid. Because ownership
  // is never a separate write (it is merged into `extra`/the payload
  // object BEFORE the one POST call, not patched on afterward), there is
  // no code path that could insert the entity row while silently dropping
  // ownership: the database rejects the whole statement, so this proves
  // "a required-ownership failure cannot return success with an unowned
  // character" for real, not merely by reading the code.
  //
  // PARTIAL-RECORD SAFETY: a failed INSERT writes nothing at all (single
  // statement, no multi-row transaction to partially commit), so there is
  // no partial `entities` row left to roll back or clean up -- confirmed
  // below by an unchanged entity count. The ONE path that still begins
  // with a different write (create-v2.post.ts's own `block_instances`
  // catalogue_selection row, written only AFTER its entities insert
  // already succeeded) cannot be reached here either, since the entities
  // insert itself is what fails.
  const malformedOwnerAccountId = 'not-a-valid-uuid'

  it('create.post.ts: a non-UUID owner value fails the single atomic entity write, not merely a request check -- no entity is left behind', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create.post.ts')
    const forgedPrincipal = principalFor(malformedOwnerAccountId, { [String(worldId)]: 'player' })
    const before = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    const { contentType, buffer } = multipartBody({ title: 'Ownership Failure PC (create.post)', characterType: 'pc' })
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body: buffer, contentType, principal: forgedPrincipal })
    await expect(mod.default(event)).rejects.toBeTruthy()
    const after = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    expect(Number(after.data[0].count.id)).toBe(Number(before.data[0].count.id))
  })

  it('create-v2.post.ts: a non-UUID owner value fails the single atomic entity write, not merely a request check -- no entity is left behind', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/create-v2.post.ts')
    const forgedPrincipal = principalFor(malformedOwnerAccountId, { [String(worldId)]: 'player' })
    const before = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    const body = {
      title: 'Ownership Failure PC (create-v2.post)',
      species: { packageId: testPackageId, slug: 'test-species' },
      class: { packageId: testPackageId, slug: 'test-class' },
      background: { packageId: testPackageId, slug: 'test-background' }
    }
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body, principal: forgedPrincipal })
    await expect(mod.default(event)).rejects.toBeTruthy()
    const after = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    expect(Number(after.data[0].count.id)).toBe(Number(before.data[0].count.id))
  })

  it('builder.post.ts: a non-UUID owner value fails the single atomic entity write, not merely a request check -- no entity is left behind', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/builder.post.ts')
    const forgedPrincipal = principalFor(malformedOwnerAccountId, { [String(worldId)]: 'player' })
    const before = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    const body = { name: 'Ownership Failure PC (builder.post)', classEntityId: builderClassEntityId, speciesEntityId: builderSpeciesEntityId }
    const event = makeEvent({ method: 'POST', params: { id: String(worldId) }, body, principal: forgedPrincipal })
    await expect(mod.default(event)).rejects.toBeTruthy()
    const after = await admin(`/items/entities?filter[world_id][_eq]=${worldId}&aggregate[count]=id`)
    expect(Number(after.data[0].count.id)).toBe(Number(before.data[0].count.id))
  })
})

describe('sheet read-gate (sheet.post.ts / sheet.get.ts) preserves read-only viewing', () => {
  it('reports permissions and keeps the sheet readable for non-owners, denies non-members', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet.post.ts')

    const ownerView = await mod.default(makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: playerAP })) as SheetPostResponse
    expect(ownerView.permissions).toMatchObject({ isOwner: true, canManage: false, canEdit: true })

    const otherPlayerView = await mod.default(makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: playerBP })) as SheetPostResponse
    expect(otherPlayerView.permissions).toMatchObject({ isOwner: false, canEdit: false })

    const worldbuilderView = await mod.default(makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: worldbuilderP })) as SheetPostResponse
    expect(worldbuilderView.permissions).toMatchObject({ isOwner: false, canEdit: false })

    const gmView = await mod.default(makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: gmP })) as SheetPostResponse
    expect(gmView.permissions).toMatchObject({ canManage: true, canEdit: true })

    // A non-member is authenticated but holds no `world.read` capability
    // for this World at all, so requireCapability's own fail-closed shape
    // applies: 403 (not 404 -- 404 is reserved for "could not find the
    // record", a different failure than "not allowed to look").
    const denied = makeEvent({ method: 'POST', params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: nonMemberP })
    await expect(mod.default(denied)).rejects.toMatchObject({ statusCode: 403 })
  })
})

// These five routes previously had NO authorization check whatsoever --
// closed via the new requireCharacterReadById helper (character-
// authorization.ts), which wraps the exact requireCapability('world.read')
// + fetchCharacterVisibilityRecord + mayReadRecord sequence sheet.get.ts/
// sheet.post.ts already used, so this is the READ-visibility policy, not
// the ownership/control policy -- a read-only viewer must still succeed.
async function assertSheetReadGate(
  handler: (event: ReturnType<typeof makeEvent>) => Promise<unknown>,
  opts: { expectAuthorizedSuccess?: boolean } = {}
) {
  const { expectAuthorizedSuccess = true } = opts

  // Non-member: authenticated, but holds no world.read for this World.
  const nonMember = makeEvent({ params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: nonMemberP })
  expect(await statusOf(() => handler(nonMember))).toBe(403)

  // Member of a different World only (not this one).
  const otherWorldMember = makeEvent({ params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: otherWorldOnlyP })
  expect(await statusOf(() => handler(otherWorldMember))).toBe(403)

  // A World member, but the character is private and owned by someone else.
  const visibilityDenied = makeEvent({ params: { id: String(worldId), entityId: String(privatePcOwnedByA) }, principal: playerBP })
  expect(await statusOf(() => handler(visibilityDenied))).toBe(404)

  if (expectAuthorizedSuccess) {
    // An authorized read-only viewer (teammate, not the owner, not Owner/GM)
    // reading a 'world'-visibility PC must still succeed.
    const authorizedReader = makeEvent({ params: { id: String(worldId), entityId: String(pcOwnedByA) }, principal: playerBP })
    expect(await statusOf(() => handler(authorizedReader))).toBe(200)
  }
}

describe('sheet/* GET read-gate: previously-unauthenticated character-data routes', () => {
  it('sheet/inventory.get.ts', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet/inventory.get.ts')
    await assertSheetReadGate(mod.default)
  })

  it('sheet/feature-manifest.get.ts', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet/feature-manifest.get.ts')
    await assertSheetReadGate(mod.default)
  })

  it('sheet/inventory-transfers.get.ts', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet/inventory-transfers.get.ts')
    await assertSheetReadGate(mod.default)
  })

  it('sheet/subclass-options.get.ts', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet/subclass-options.get.ts')
    await assertSheetReadGate(mod.default)
  })

  // The authorized-success path is deliberately NOT exercised here: past
  // the auth gate this route opens a long-lived SSE stream and registers
  // `req.on('close')`/`req.on('aborted')` listeners, which this harness's
  // hand-built fake `req` (a plain object, not a real EventEmitter) cannot
  // satisfy. The rejection paths alone prove the gate fires before any of
  // that streaming setup (res.writeHead included) runs.
  it('sheet/realtime/transfer-events.get.ts (rejection paths only -- see comment)', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/sheet/realtime/transfer-events.get.ts')
    await assertSheetReadGate(mod.default, { expectAuthorizedSuccess: false })
  })
})

describe('closeout pass: remaining character-read gaps outside sheet/*', () => {
  it('class-features.get.ts (entities/[entityId] family -- same param shape as sheet/*)', async () => {
    const mod = await import('../../server/api/worlds/[id]/entities/[entityId]/class-features.get.ts')
    await assertSheetReadGate(mod.default)
  })

  it('progression.get.ts (characters/[characterId] family -- its own stronger existing world-scope check in resolveCurrentProgression is unchanged; this proves the newly-added WHO-may-ask check)', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/progression.get.ts')

    const nonMember = makeEvent({ params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: nonMemberP })
    expect(await statusOf(() => mod.default(nonMember))).toBe(403)

    const otherWorldMember = makeEvent({ params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: otherWorldOnlyP })
    expect(await statusOf(() => mod.default(otherWorldMember))).toBe(403)

    const visibilityDenied = makeEvent({ params: { id: String(worldId), characterId: String(privatePcOwnedByA) }, principal: playerBP })
    expect(await statusOf(() => mod.default(visibilityDenied))).toBe(404)

    // pcOwnedByA has no catalogue_selection block (created directly via the
    // fixture helper, never through create-v2.post.ts), so
    // resolveCurrentProgression legally reports its own distinct
    // 'no-catalogue-selection' -> 409 for ANY caller who clears the read
    // gate -- proving the gate passed (409, not 401/403/404) without
    // depending on a catalogue-backed character existing in this fixture.
    const authorizedReader = makeEvent({ params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: playerBP })
    expect(await statusOf(() => mod.default(authorizedReader))).toBe(409)
  })

  it('deletion-impact.get.ts: left unchanged -- its existing Owner/GM/Platform-Admin check is already a strict superset of the general read policy', async () => {
    const mod = await import('../../server/api/worlds/[id]/characters/[characterId]/deletion-impact.get.ts')
    // A Player who owns the character (and could therefore read it under
    // the general policy) still cannot preview its deletion -- the
    // existing operation-specific check is stricter than "may read,"
    // exactly as its own header documents, and this pass does not weaken it.
    const ownerButNotManager = makeEvent({ params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: playerAP })
    expect(await statusOf(() => mod.default(ownerButNotManager))).toBe(403)

    const manager = makeEvent({ params: { id: String(worldId), characterId: String(pcOwnedByA) }, principal: gmP })
    expect(await statusOf(() => mod.default(manager))).toBe(200)
  })
})
