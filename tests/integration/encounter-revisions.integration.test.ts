// Encounter revision log + canonical writer, against a REAL disposable
// Directus + PostgreSQL (response cache ENABLED on the disposable container).
//
// What is real: encounter-persistence.ts, encounter-active-slot.ts,
// encounter-actions.ts, encounter-view.ts, map-token-store.ts, the real
// capability bundles (WORLD_ROLE_CAPABILITIES) and record-visibility policy,
// and every unique constraint on encounter_revisions / encounter_active_slots.
// What is stubbed: only the map-tokens SERVICE's viewer filter (it needs a
// map + layer stack) and the Rules runtime (no package is needed here).
//
// REQUIRES: OWNERSHIP_TEST_DIRECTUS_URL, OWNERSHIP_TEST_DIRECTUS_TOKEN
// (the disposable instance), with scripts/directus/create-encounter-revisions-schema.mjs
// and create-map-tokens-schema.mjs applied. Run via `pnpm run test:integration`.
import { randomUUID } from 'node:crypto'
import { createError, getCookie, setCookie } from 'h3'
import { $fetch } from 'ofetch'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Principal } from '../../server/utils/authorization'
import type { EncounterOp } from '../../server/utils/encounter-actions'

type TestGlobals = { __partyMembers?: Array<{ entityId: string, name: string }>, __worldId?: string | number }

const DIRECTUS_URL = process.env.OWNERSHIP_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.OWNERSHIP_TEST_DIRECTUS_TOKEN
if (!DIRECTUS_URL || !DIRECTUS_TOKEN) {
  throw new Error('OWNERSHIP_TEST_DIRECTUS_URL / OWNERSHIP_TEST_DIRECTUS_TOKEN are not both set -- see this file\'s header.')
}
process.env.DIRECTUS_URL = DIRECTUS_URL
process.env.DIRECTUS_TOKEN = DIRECTUS_TOKEN

const shims = globalThis as unknown as Record<string, unknown>
shims.createError = createError
shims.getCookie = getCookie
shims.setCookie = setCookie
shims.$fetch = $fetch
shims.useRuntimeConfig = () => ({ public: {}, directusToken: '' })
shims.defineEventHandler = <T>(fn: T): T => fn

const MAP = '6e6e6e6e-0000-4000-8000-0000000000e1'

// Viewer filter for tokens: a manager sees every token, anyone else only
// `world`-visible ones. (The real service layers map/layer audiences on top;
// that logic is covered by its own tests.)
vi.mock('../../server/utils/map-tokens', async () => {
  const store = await import('../../server/utils/map-token-store')
  const { WORLD_ROLE_CAPABILITIES: _unused } = await import('../../server/utils/authorization')
  return {
    getPartyRail: async (_p: unknown, _w: string, key: string) => ({
      isManager: true, contexts: [], selectedKey: key,
      members: (globalThis as unknown as TestGlobals).__partyMembers ?? []
    }),
    listMapTokens: async (principal: Principal, _worldId: string, mapId: string) => {
      const manager = principal.worldCapabilities.get(String((globalThis as unknown as TestGlobals).__worldId))?.has('world.session.run') === true
      const rows = await store.listTokenRows(mapId)
      return rows
        .filter((row) => manager || row.visibility === 'world')
        .map((row) => ({
          id: row.id, layerId: 'tokens-1', order: 0, sourceType: row.sourceType, name: row.name,
          x: row.x, y: row.y, size: row.size, artUrl: '', canMove: false, canManage: manager,
          ...(manager ? { visibility: row.visibility } : {}),
          ...(row.sourceType === 'character' ? { source: { ref: row.sourceRef } } : {})
        }))
    }
  }
})
vi.mock('../../server/utils/world-runtime-service', () => ({ getWorldRuntime: async () => ({ configured: false }) }))

const { WORLD_ROLE_CAPABILITIES } = await import('../../server/utils/authorization')
const { __setCharacterChangePublisherForTesting } = await import('../../server/utils/character-change-scope')
__setCharacterChangePublisherForTesting(() => {})

async function admin(path: string, options: RequestInit = {}) {
  const res = await fetch(`${DIRECTUS_URL}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${DIRECTUS_TOKEN}`, 'Content-Type': 'application/json', ...(options.headers || {}) }
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`admin ${options.method || 'GET'} ${path} -> ${res.status}: ${text}`)
  return text ? JSON.parse(text) : null
}

function principalFor(accountId: string, worldId: number, role: keyof typeof WORLD_ROLE_CAPABILITIES): Principal {
  return Object.freeze({
    accountId,
    accountLookupKeys: Object.freeze([accountId]),
    platformCapabilities: new Set(),
    worldCapabilities: new Map([[String(worldId), new Set(WORLD_ROLE_CAPABILITIES[role])]])
  }) as unknown as Principal
}

const RUN = `enc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
const created = { entities: [] as number[], tokens: [] as string[], worlds: [] as number[], encounters: [] as number[] }
let rid = 0
const nextId = () => `req-${RUN}-${rid++}`

let worldId: number
let ownerP: Principal, gmP: Principal, playerP: Principal, otherPlayerP: Principal, outsiderP: Principal
let pcA: number, pcB: number, pcPlayer: number

const actions = await import('../../server/utils/encounter-actions')
const persistence = await import('../../server/utils/encounter-persistence')
const view = await import('../../server/utils/encounter-view')
const slots = await import('../../server/utils/encounter-active-slot')
const tokenStore = await import('../../server/utils/map-token-store')

async function newEncounter(title = `Fight ${RUN}`) {
  const e = await persistence.createEncounter(worldId, title, MAP, randomUUID())
  created.encounters.push(Number(e.id))
  return String(e.id)
}

async function run(p: Principal, encounterId: string, op: EncounterOp, expectedRevision?: number, requestId = nextId(), expectedView?: string) {
  return actions.applyEncounterCommand(p, String(worldId), encounterId, { requestId, expectedRevision, expectedView, op })
}

async function rev(encounterId: string) {
  return (await persistence.loadCurrentEncounter(worldId, encounterId))!
}

async function addEnemyToken(name: string, visibility: 'world' | 'private') {
  const row = await tokenStore.insertTokenRow({
    worldId: String(worldId), mapId: MAP, sourceType: 'enemy', sourceRef: `catalogue:test:${name}`,
    slotKey: `${RUN}:${name}:${rid++}`, name, x: 1, y: 1, size: 10, visibility, layerId: 'tokens-1', createdByAccountId: randomUUID()
  })
  created.tokens.push(row!.id)
  return row!.id
}

beforeAll(async () => {
  worldId = Number((await admin('/items/worlds', {
    method: 'POST', body: JSON.stringify({ name: `Encounters ${RUN}`, system_key: 'dnd5e', visibility: 'private' })
  })).data.id)
  created.worlds.push(worldId)
  ;(globalThis as unknown as TestGlobals).__worldId = worldId
  ownerP = principalFor(randomUUID(), worldId, 'owner')
  gmP = principalFor(randomUUID(), worldId, 'gm')
  playerP = principalFor(randomUUID(), worldId, 'player')
  otherPlayerP = principalFor(randomUUID(), worldId, 'player')
  outsiderP = Object.freeze({
    accountId: randomUUID(), accountLookupKeys: [randomUUID()], platformCapabilities: new Set(), worldCapabilities: new Map()
  }) as unknown as Principal

  const mk = async (title: string, owner: string | null, entityType = 'character') => {
    const res = await admin('/items/entities', {
      method: 'POST',
      body: JSON.stringify({ world_id: worldId, entity_type: entityType, title: `${title} ${RUN}`, status: 'published', visibility: 'world', owner_account_id: owner })
    })
    created.entities.push(Number(res.data.id))
    return Number(res.data.id)
  }
  pcA = await mk('Aria', null)
  pcB = await mk('Bram', null)
  pcPlayer = await mk('Pia', playerP.accountId, 'pc')
  ;(globalThis as unknown as TestGlobals).__partyMembers = [{ entityId: String(pcA), name: 'Aria' }, { entityId: String(pcB), name: 'Bram' }]
}, 60_000)

// Each test starts with a free World slot (a test that starts an encounter and
// does not end it would otherwise -- correctly -- block the next one).
afterEach(async () => {
  const rows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=id&limit=-1`)).data
  for (const r of rows) await admin(`/items/encounter_active_slots/${r.id}`, { method: 'DELETE' }).catch(() => {})
})

afterAll(async () => {
  for (const id of created.encounters) {
    const revs = await admin(`/items/encounter_revisions?filter[encounter_id][_eq]=${id}&fields=id&limit=-1`).catch(() => ({ data: [] }))
    for (const r of revs.data) await admin(`/items/encounter_revisions/${r.id}`, { method: 'DELETE' }).catch(() => {})
    await admin(`/items/entities/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  const sl = await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=id&limit=-1`).catch(() => ({ data: [] }))
  for (const r of sl.data) await admin(`/items/encounter_active_slots/${r.id}`, { method: 'DELETE' }).catch(() => {})
  for (const id of created.tokens) await admin(`/items/map_tokens/${id}`, { method: 'DELETE' }).catch(() => {})
  for (const id of created.entities) await admin(`/items/entities/${id}`, { method: 'DELETE' }).catch(() => {})
  for (const id of created.worlds) await admin(`/items/worlds/${id}`, { method: 'DELETE' }).catch(() => {})
})

describe('authorization', () => {
  it('BOTH Owner and GM hold world.session.run; Player and non-member do not', async () => {
    const { can } = await import('../../server/utils/authorization')
    const scope = { kind: 'world', worldId: String(worldId) } as const
    expect(can(ownerP, 'world.session.run', scope)).toBe(true)
    expect(can(gmP, 'world.session.run', scope)).toBe(true)
    expect(can(playerP, 'world.session.run', scope)).toBe(false)
    expect(can(outsiderP, 'world.session.run', scope)).toBe(false)
  })

  it('a new encounter is GM-only: private entity, invisible to a Player, to a non-member, and unpublished', async () => {
    const id = await newEncounter('Ambush at the Gate')
    const entity = (await admin(`/items/entities/${id}`)).data
    expect(entity.visibility).toBe('private')
    expect((await view.getEncounterView(playerP, worldId, id)).available).toBe(false)
    expect((await view.getEncounterView(outsiderP, worldId, id)).available).toBe(false)
    expect((await view.getEncounterView(ownerP, worldId, id)).available).toBe(true)
    expect((await view.getEncounterView(gmP, worldId, id)).available).toBe(true)
  })

  it('Show to Players publishes a PUBLIC title; starting never publishes; unpublish hides again', async () => {
    const id = await newEncounter('Secret: cultists in the cellar')
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'set-initiative', characterId: String(pcA), initiative: 10 }, cur.revision)
    cur = await rev(id)
    expect((await run(gmP, id, { type: 'start' }, cur.revision)).ok).toBe(true)
    expect((await view.getEncounterView(playerP, worldId, id)).available).toBe(false)

    cur = await rev(id)
    expect((await run(gmP, id, { type: 'publish', publicTitle: '  ' }, cur.revision)).ok).toBe(false)
    const pub = await run(gmP, id, { type: 'publish', publicTitle: 'A tense cellar' }, cur.revision)
    expect(pub.ok).toBe(true)
    const entity = (await admin(`/items/entities/${id}`)).data
    expect([entity.visibility, entity.title]).toEqual(['world', 'A tense cellar'])
    const seen = await view.getEncounterView(playerP, worldId, id)
    expect(seen.available && seen.encounter.title).toBe('A tense cellar')
    expect(JSON.stringify(seen)).not.toContain('cultists')
    // A Player's payload has no revision, no map, no GM title.
    expect(seen.available && 'revision' in seen.encounter).toBe(false)
    expect(seen.available && 'mapId' in seen.encounter).toBe(false)
    expect(seen.available && 'gmTitle' in seen.encounter).toBe(false)

    cur = await rev(id)
    await run(gmP, id, { type: 'unpublish' }, cur.revision)
    expect((await view.getEncounterView(playerP, worldId, id)).available).toBe(false)
    expect(((await admin(`/items/entities/${id}`)).data).visibility).toBe('private')
  })
})

describe('database-enforced concurrency', () => {
  it('N concurrent commands on the same revision: exactly one commits, the rest conflict', async () => {
    const id = await newEncounter()
    const base = (await rev(id)).revision
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      run(gmP, id, { type: 'set-title', title: `T-${Math.random()}` }, base)))
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1)
    expect(results.filter((r) => !r.ok && r.code === 'stale')).toHaveLength(7)
    const rows = (await admin(`/items/encounter_revisions?filter[encounter_id][_eq]=${id}&fields=revision&limit=-1`)).data
    expect(rows.map((r: { revision: number }) => r.revision).sort()).toEqual([1, 2])
  })

  it('the SAME request id fired concurrently commits once (request_key), all callers succeed', async () => {
    const id = await newEncounter()
    const base = (await rev(id)).revision
    const requestId = nextId()
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      run(gmP, id, { type: 'set-title', title: 'Once' }, base, requestId)))
    expect(results.every((r) => r.ok)).toBe(true)
    const rows = (await admin(`/items/encounter_revisions?filter[request_key][_eq]=${id}:${requestId}&fields=id&limit=-1`)).data
    expect(rows).toHaveLength(1)
    expect((await rev(id)).revision).toBe(base + 1)
  })

  it('a request id reused for a DIFFERENT operation, or by a different account, fails', async () => {
    const id = await newEncounter()
    const base = (await rev(id)).revision
    const requestId = nextId()
    expect((await run(gmP, id, { type: 'set-title', title: 'First' }, base, requestId)).ok).toBe(true)
    const different = await run(gmP, id, { type: 'set-title', title: 'Different' }, base, requestId)
    expect(different.ok === false && different.code).toBe('request-reused')
    const otherActor = await run(ownerP, id, { type: 'set-title', title: 'First' }, base, requestId)
    expect(otherActor.ok === false && otherActor.code).toBe('request-reused')
    expect((await rev(id)).state.title).toBe('First')
  })

  it('a request id is scoped to its encounter', async () => {
    const a = await newEncounter(); const b = await newEncounter()
    const requestId = nextId()
    expect((await run(gmP, a, { type: 'set-title', title: 'A' }, (await rev(a)).revision, requestId)).ok).toBe(true)
    const inB = await run(gmP, b, { type: 'set-title', title: 'A' }, (await rev(b)).revision, requestId)
    expect(inB.ok && inB.replayed).toBe(false)
    expect((await rev(b)).state.title).toBe('A')
  })

  it('every state-changing command requires expectedRevision', async () => {
    const id = await newEncounter()
    const res = await run(gmP, id, { type: 'set-title', title: 'x' }, undefined)
    expect(res.ok === false && res.status).toBe(400)
  })

  it('a stale Add of a combatant that was REMOVED conflicts; a repeated Add of a present one is a no-op success', async () => {
    const id = await newEncounter()
    let cur = await rev(id)
    const add = { type: 'add-character', characterId: String(pcA) } as const
    expect((await run(gmP, id, add, cur.revision)).ok).toBe(true)
    const staleBase = (await rev(id)).revision

    // Present already, stale revision: no-op success.
    const again = await run(gmP, id, add, cur.revision)
    expect(again.ok && !again.changed).toBe(true)

    // Remove, then replay the old Add against the old revision: must NOT resurrect.
    cur = await rev(id)
    expect((await run(gmP, id, { type: 'remove', characterId: String(pcA) }, cur.revision)).ok).toBe(true)
    const resurrect = await run(gmP, id, add, staleBase)
    expect(resurrect.ok === false && resurrect.code).toBe('stale')
    expect((await rev(id)).state.combatants).toHaveLength(0)
  })

  it('remove / reorder / set-initiative are NOT commutative: stale ones conflict', async () => {
    const id = await newEncounter()
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcB) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'set-initiative', characterId: String(pcA), initiative: 5 }, cur.revision)
    const stale = (await rev(id)).revision - 1
    for (const op of [
      { type: 'set-initiative', characterId: String(pcB), initiative: 9 },
      { type: 'remove', characterId: String(pcB) },
      { type: 'move', combatantId: 'x', toIndex: 0 }
    ] as const) {
      const r = await run(gmP, id, op, stale)
      expect(r.ok === false && r.code).toBe('stale')
    }
  })
})

describe('lost response and restart', () => {
  it('a retry after a committed write whose response was lost does not advance twice', async () => {
    const id = await newEncounter()
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcB) }, cur.revision)
    for (const [who, init] of [[pcA, 20], [pcB, 10]] as const) {
      cur = await rev(id)
      await run(gmP, id, { type: 'set-initiative', characterId: String(who), initiative: init }, cur.revision)
    }
    cur = await rev(id)
    await run(gmP, id, { type: 'start' }, cur.revision)
    cur = await rev(id)

    const requestId = nextId()
    const first = await run(gmP, id, { type: 'advance' }, cur.revision, requestId)
    expect(first.ok && first.changed).toBe(true)
    const stateAfter = (await rev(id)).state
    // "Lost response": the client never saw `first` and retries with the same
    // requestId AND the same (now stale) expectedRevision.
    const retry = await run(gmP, id, { type: 'advance' }, cur.revision, requestId)
    expect(retry.ok && retry.replayed).toBe(true)
    expect((await rev(id)).state).toEqual(stateAfter)
    expect((await rev(id)).revision).toBe(cur.revision + 1)
  })

  it('...including after an APP RESTART (fresh module graph, no in-memory state)', async () => {
    const id = await newEncounter()
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'set-initiative', characterId: String(pcA), initiative: 7 }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'start' }, cur.revision)
    cur = await rev(id)
    const requestId = nextId()
    await run(gmP, id, { type: 'advance' }, cur.revision, requestId)
    const committed = await rev(id)

    vi.resetModules()
    const restarted = await import('../../server/utils/encounter-actions')
    const retry = await restarted.applyEncounterCommand(gmP, String(worldId), id, {
      requestId, expectedRevision: cur.revision, op: { type: 'advance' }
    })
    expect(retry.ok && retry.replayed).toBe(true)
    expect((await rev(id)).revision).toBe(committed.revision)
    expect((await rev(id)).state.round).toBe(committed.state.round)
  })

  it('freshness against the cache-enabled backend: every write is immediately visible to the next read', async () => {
    const id = await newEncounter()
    for (let i = 0; i < 12; i++) {
      const cur = await rev(id)
      const r = await run(gmP, id, { type: 'set-title', title: `Title ${i}` }, cur.revision)
      expect(r.ok).toBe(true)
      expect((await rev(id)).state.title).toBe(`Title ${i}`)
    }
  })
})

describe('one coherent state', () => {
  it('round, current turn and order commit together as ONE revision row', async () => {
    const id = await newEncounter()
    for (const [who, init] of [[pcA, 18], [pcB, 9]] as const) {
      let cur = await rev(id)
      await run(gmP, id, { type: 'add-character', characterId: String(who) }, cur.revision)
      cur = await rev(id)
      await run(gmP, id, { type: 'set-initiative', characterId: String(who), initiative: init }, cur.revision)
    }
    let cur = await rev(id)
    await run(gmP, id, { type: 'start' }, cur.revision)
    for (let i = 0; i < 3; i++) { cur = await rev(id); await run(gmP, id, { type: 'advance' }, cur.revision) }
    const row = (await admin(`/items/encounter_revisions?filter[encounter_id][_eq]=${id}&sort=-revision&limit=1`)).data[0]
    expect(row.state.round).toBe(2)
    // a(18) -> b(9) -> a (round 2) -> b: three advances land on b in round 2.
    const b = row.state.combatants.find((c: { ref: string }) => c.ref === String(pcB))
    expect(row.state.currentCombatantId).toBe(b.id)
    expect(row.action_type).toBe('advance')
  })
})

describe('one active encounter per World (database unique key)', () => {
  async function ready(): Promise<string> {
    const id = await newEncounter()
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'set-initiative', characterId: String(pcA), initiative: 3 }, cur.revision)
    return id
  }

  it('two encounters started at the same moment: exactly one starts', async () => {
    const a = await ready(); const b = await ready()
    const [ra, rb] = await Promise.all([
      run(gmP, a, { type: 'start' }, (await rev(a)).revision),
      run(ownerP, b, { type: 'start' }, (await rev(b)).revision)
    ])
    expect([ra.ok, rb.ok].filter(Boolean)).toHaveLength(1)
    const loser = ra.ok ? rb : ra
    expect(!loser.ok && loser.code).toBe('another-encounter-active')
    const slotRows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&limit=-1`)).data
    expect(slotRows).toHaveLength(1)
    // Ending releases it; the other can now start; a paused one still holds it.
    const winner = ra.ok ? a : b; const other = ra.ok ? b : a
    await run(gmP, winner, { type: 'pause' }, (await rev(winner)).revision)
    expect((await run(gmP, other, { type: 'start' }, (await rev(other)).revision)).ok).toBe(false)
    await run(gmP, winner, { type: 'end' }, (await rev(winner)).revision)
    expect((await run(gmP, other, { type: 'start' }, (await rev(other)).revision)).ok).toBe(true)
    // Reopening the ended one is blocked while the other is active.
    const reopen = await run(gmP, winner, { type: 'reopen' }, (await rev(winner)).revision)
    expect(reopen.ok === false && reopen.code).toBe('another-encounter-active')
    await run(gmP, other, { type: 'end' }, (await rev(other)).revision)
    expect((await run(gmP, winner, { type: 'reopen' }, (await rev(winner)).revision)).ok).toBe(true)
    await run(gmP, winner, { type: 'end' }, (await rev(winner)).revision)
  })

  it('a crashed start leaves a slot that heals only after the staleness window', async () => {
    const stuck = await ready(); const next = await ready()
    // Simulate: slot taken, revision never committed (process died in between).
    expect((await slots.acquireActiveSlot(worldId, stuck)).ok).toBe(true)
    const blocked = await run(gmP, next, { type: 'start' }, (await rev(next)).revision)
    expect(blocked.ok).toBe(false) // young slot: not stolen
    await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}`, {
      method: 'PATCH', body: JSON.stringify({ acquired_at: new Date(Date.now() - slots.SLOT_STALE_AFTER_MS - 5000).toISOString() })
    }).catch(async () => {
      const rows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=id`)).data
      for (const r of rows) await admin(`/items/encounter_active_slots/${r.id}`, { method: 'PATCH', body: JSON.stringify({ acquired_at: new Date(Date.now() - slots.SLOT_STALE_AFTER_MS - 5000).toISOString() }) })
    })
    const healed = await run(gmP, next, { type: 'start' }, (await rev(next)).revision)
    expect(healed.ok).toBe(true)
    await run(gmP, next, { type: 'end' }, (await rev(next)).revision)
  })
})

describe('Player access and hidden combatants', () => {
  it('a Player sees only visible combatants, with opaque ids, no revision and no hidden-state counters', async () => {
    const id = await newEncounter()
    const pubToken = await addEnemyToken('Goblin Scout', 'world')
    const secretToken = await addEnemyToken('Hidden Assassin', 'private')
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcPlayer) }, cur.revision)
    for (const t of [pubToken, secretToken]) {
      cur = await rev(id)
      expect((await run(gmP, id, { type: 'add-token', tokenId: t }, cur.revision)).ok).toBe(true)
    }
    const order: Array<[string, number]> = [[`character:${pcPlayer}`, 15], [`token:${secretToken}`, 12], [`token:${pubToken}`, 8]]
    for (const [key, init] of order) {
      cur = await rev(id)
      const c = cur.state.combatants.find((x) => x.key === key)!
      await run(gmP, id, { type: 'set-initiative', combatantId: c.id, initiative: init }, cur.revision)
    }
    cur = await rev(id)
    await run(gmP, id, { type: 'publish', publicTitle: 'Skirmish' }, cur.revision)

    const player = await view.getEncounterView(playerP, worldId, id)
    expect(player.available).toBe(true)
    if (!player.available) return
    const text = JSON.stringify(player)
    expect(text).not.toContain('Hidden Assassin')
    expect(text).not.toContain(secretToken)
    expect(player.encounter.turnOrder.map((c) => c.name)).toEqual([`Pia ${RUN}`, 'Goblin Scout'])
    expect(player.encounter.canManage).toBe(false)
    expect('revision' in player.encounter).toBe(false)
    expect(player.encounter.turnOrder.every((c) => /^cmb_[A-Za-z0-9_-]{12}$/.test(c.combatantId))).toBe(true)
    expect(player.encounter.turnOrder.every((c) => c.hidden === undefined && c.removedFromMap === undefined)).toBe(true)
    // Manager still sees the hidden one, flagged.
    const gm = await view.getEncounterView(gmP, worldId, id)
    expect(gm.available && gm.encounter.turnOrder.map((c) => c.name)).toEqual([`Pia ${RUN}`, 'Hidden Assassin', 'Goblin Scout'])
    expect(gm.available && gm.encounter.turnOrder[1]!.hidden).toBe(true)
  })

  it('hidden current turn: no row is marked current and the note is neutral', async () => {
    const id = await newEncounter()
    const secretToken = await addEnemyToken('Wraith', 'private')
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-token', tokenId: secretToken }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcPlayer) }, cur.revision)
    for (const [key, init] of [[`token:${secretToken}`, 20], [`character:${pcPlayer}`, 5]] as const) {
      cur = await rev(id)
      await run(gmP, id, { type: 'set-initiative', combatantId: cur.state.combatants.find((c) => c.key === key)!.id, initiative: init }, cur.revision)
    }
    cur = await rev(id); await run(gmP, id, { type: 'publish', publicTitle: 'Dusk' }, cur.revision)
    cur = await rev(id)
    // Free the World's single active slot from any earlier encounter first.
    expect((await run(gmP, id, { type: 'start' }, cur.revision)).ok).toBe(true)

    const player = await view.getEncounterView(playerP, worldId, id)
    if (!player.available) throw new Error('expected view')
    expect(player.encounter.turnNote).toBe('gm-resolving')
    expect(player.encounter.currentCombatant).toBeNull()
    expect(player.encounter.turnOrder.some((c) => c.isCurrentTurn)).toBe(false)
    expect(player.encounter.nextCombatant).toBeNull()
    expect(JSON.stringify(player)).not.toContain('Wraith')
    cur = await rev(id)
    await run(gmP, id, { type: 'end' }, cur.revision)
  })

  it('a Player cannot manage anything, and may set ONLY their own unset initiative once', async () => {
    const id = await newEncounter()
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcPlayer) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'publish', publicTitle: 'Open table' }, cur.revision)

    const shown = async (p: Principal) => {
      const v = await view.getEncounterView(p, worldId, id)
      if (!v.available) throw new Error('no view')
      return v.encounter
    }
    expect((await run(playerP, id, { type: 'start' }, undefined, nextId(), (await shown(playerP)).viewDigest)).ok).toBe(false)
    expect((await run(playerP, id, { type: 'remove', characterId: String(pcPlayer) }, undefined, nextId(), (await shown(playerP)).viewDigest)).ok).toBe(false)

    // Someone else's character: refused.
    const notMine = await run(playerP, id, { type: 'set-initiative', characterId: String(pcA), initiative: 20 }, undefined, nextId(), (await shown(playerP)).viewDigest)
    expect(notMine.ok === false && notMine.code).toBe('forbidden')
    // Another player cannot set Pia's.
    const otherP = await run(otherPlayerP, id, { type: 'set-initiative', characterId: String(pcPlayer), initiative: 20 }, undefined, nextId(), (await shown(otherPlayerP)).viewDigest)
    expect(otherP.ok === false && otherP.code).toBe('forbidden')

    // Own character, unset: allowed with the digest of what they were shown...
    const digest = (await shown(playerP)).viewDigest
    const mine = await run(playerP, id, { type: 'set-initiative', characterId: String(pcPlayer), initiative: 14 }, undefined, nextId(), digest)
    expect(mine.ok).toBe(true)
    // ...a stale digest conflicts (no silent apply)...
    const stale = await run(playerP, id, { type: 'set-initiative', characterId: String(pcPlayer), initiative: 3 }, undefined, nextId(), digest)
    expect(stale.ok === false && stale.code).toBe('stale')
    // ...and once set, the Player may not overwrite it, even with a fresh digest.
    const second = await run(playerP, id, { type: 'set-initiative', characterId: String(pcPlayer), initiative: 3 }, undefined, nextId(), (await shown(playerP)).viewDigest)
    expect(second.ok === false && second.code).toBe('initiative-set')
    expect((await rev(id)).state.combatants.find((c) => c.ref === String(pcPlayer))!.initiative).toBe(14)
    // The GM may override.
    cur = await rev(id)
    expect((await run(gmP, id, { type: 'set-initiative', characterId: String(pcPlayer), initiative: 2 }, cur.revision)).ok).toBe(true)
  })

  it('concurrent Player submissions respect the rule: exactly one lands', async () => {
    const id = await newEncounter()
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcPlayer) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'publish', publicTitle: 'Race' }, cur.revision)
    const digest = (await (async () => { const v = await view.getEncounterView(playerP, worldId, id); return v.available ? v.encounter.viewDigest : '' })())
    const results = await Promise.all([11, 12, 13, 14, 15].map((n) =>
      run(playerP, id, { type: 'set-initiative', characterId: String(pcPlayer), initiative: n }, undefined, nextId(), digest)))
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1)
  })

  it('a hidden-only change is broadcast to managers only; a visible change reaches everyone', async () => {
    const bridge = await import('../../server/utils/map-realtime-bridge')
    const got = { manager: 0, player: 0 }
    const un1 = bridge.registerMapRealtimeClient({ worldId, manager: true, send: () => { got.manager++ } })
    const un2 = bridge.registerMapRealtimeClient({ worldId, manager: false, send: () => { got.player++ } })
    try {
      const id = await newEncounter()
      const secret = await addEnemyToken('Lurker', 'private')
      let cur = await rev(id)
      await run(gmP, id, { type: 'add-token', tokenId: secret }, cur.revision)
      expect(got).toEqual({ manager: 1, player: 0 })
      cur = await rev(id)
      await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
      expect(got.player).toBe(1)
    } finally { un1(); un2() }
  })
})

describe('legacy adoption', () => {
  it('a v1 encounter keeps its order, conditions, round and current turn, and the legacy block is never rewritten', async () => {
    const entity = (await admin('/items/entities', {
      method: 'POST',
      body: JSON.stringify({ world_id: worldId, entity_type: 'encounter', title: `Legacy ${RUN}`, status: 'draft', visibility: 'world' })
    })).data
    created.encounters.push(Number(entity.id))
    const legacy = {
      status: 'active', round: 4, currentTurnCharacterId: String(pcB),
      combatants: [
        { characterId: String(pcA), initiative: 8, conditions: [{ id: 'condition-1', conditionId: 'prone', duration: 2 }] },
        { characterId: String(pcB), initiative: 17, conditions: [] }
      ]
    }
    const block = (await admin('/items/block_instances', {
      method: 'POST', body: JSON.stringify({ entity_id: entity.id, block_key: 'encounter_state', label: 'Encounter State', sort: 10, data: legacy })
    })).data

    const before = await rev(String(entity.id))
    expect(before.revision).toBe(0)
    expect(before.state.round).toBe(4)
    expect(before.state.status).toBe('running')
    expect(before.state.combatants.map((c) => c.ref)).toEqual([String(pcB), String(pcA)])
    expect(before.state.combatants.find((c) => c.ref === String(pcA))!.conditions[0]!.conditionId).toBe('prone')

    const r = await run(gmP, String(entity.id), { type: 'set-title', title: 'Adopted' }, 0)
    expect(r.ok).toBe(true)
    const after = await rev(String(entity.id))
    expect(after.revision).toBe(1)
    expect(after.state.round).toBe(4)
    expect(after.state.currentCombatantId).toBe(after.state.combatants.find((c) => c.ref === String(pcB))!.id)
    expect(after.state.combatants.find((c) => c.ref === String(pcA))!.conditions).toHaveLength(1)
    expect(((await admin(`/items/block_instances/${block.id}`)).data).data).toEqual(legacy)
    await run(gmP, String(entity.id), { type: 'end' }, 1)
    await admin(`/items/block_instances/${block.id}`, { method: 'DELETE' })
  })
})

describe('legacy conflicts and the active-encounter limit', () => {
  const legacyBlocks: number[] = []

  // A v1 encounter that is live (has a current turn), as the old code left it.
  async function legacyLive(title: string) {
    const entity = (await admin('/items/entities', {
      method: 'POST',
      body: JSON.stringify({ world_id: worldId, entity_type: 'encounter', title: `${title} ${RUN}`, status: 'draft', visibility: 'private' })
    })).data
    created.encounters.push(Number(entity.id))
    const legacy = {
      status: 'active', round: 2, currentTurnCharacterId: String(pcA),
      combatants: [{ characterId: String(pcA), initiative: 12, conditions: [] }, { characterId: String(pcB), initiative: 9, conditions: [] }]
    }
    const block = (await admin('/items/block_instances', {
      method: 'POST', body: JSON.stringify({ entity_id: entity.id, block_key: 'encounter_state', label: 'Encounter State', sort: 10, data: legacy })
    })).data
    legacyBlocks.push(Number(block.id))
    return { id: String(entity.id), legacy, blockId: Number(block.id) }
  }

  afterEach(async () => {
    for (const id of legacyBlocks.splice(0)) await admin(`/items/block_instances/${id}`, { method: 'DELETE' }).catch(() => {})
  })

  it('two live legacy encounters are reported, nothing is silently ended, and only End is allowed', async () => {
    const a = await legacyLive('Legacy A')
    const b = await legacyLive('Legacy B')
    const live = await slots.listLiveEncounters(worldId)
    expect(live.filter((e) => e.legacy).map((e) => e.id).sort()).toEqual([a.id, b.id].sort())

    const blocked = await run(gmP, a.id, { type: 'advance' }, 0)
    expect(!blocked.ok && blocked.code).toBe('legacy-conflict')
    // Nothing was written or ended on anyone's behalf.
    expect((await rev(a.id)).revision).toBe(0)
    expect((await rev(b.id)).state.status).toBe('running')
    expect(((await admin(`/items/block_instances/${a.blockId}`)).data).data).toEqual(a.legacy)

    // The GM resolves explicitly: End one. The other can then proceed.
    expect((await run(gmP, a.id, { type: 'end' }, 0)).ok).toBe(true)
    expect((await rev(a.id)).state.status).toBe('ended')
    expect((await run(gmP, b.id, { type: 'advance' }, 0)).ok).toBe(true)
    expect((await rev(b.id)).revision).toBe(1)
    expect(((await admin(`/items/block_instances/${b.blockId}`)).data).data).toEqual(b.legacy)
    await run(gmP, b.id, { type: 'end' }, 1)
  })

  it('a new encounter cannot start while a legacy one is live, even under concurrency', async () => {
    const legacy = await legacyLive('Legacy live')
    const ids = await Promise.all([newEncounter('P1'), newEncounter('P2'), newEncounter('P3')])
    for (const id of ids) await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, (await rev(id)).revision).then(async () => {
      const cur = await rev(id)
      await run(gmP, id, { type: 'set-initiative', combatantId: cur.state.combatants[0]!.id, initiative: 10 }, cur.revision)
    })
    const results = await Promise.all(ids.map(async (id) => run(gmP, id, { type: 'start' }, (await rev(id)).revision)))
    expect(results.every((r) => !r.ok && r.code === 'legacy-conflict')).toBe(true)
    const rows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=id&limit=-1`)).data
    expect(rows).toHaveLength(0)
    expect((await rev(legacy.id)).state.status).toBe('running')
    await run(gmP, legacy.id, { type: 'end' }, 0)
  })

  it('concurrent first writes to ONE legacy encounter adopt it exactly once', async () => {
    const legacy = await legacyLive('Legacy solo')
    const results = await Promise.all(Array.from({ length: 6 }, () => run(gmP, legacy.id, { type: 'advance' }, 0)))
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1)
    expect(results.filter((r) => !r.ok && r.code === 'stale')).toHaveLength(5)
    const cur = await rev(legacy.id)
    expect(cur.revision).toBe(1)
    expect(cur.state.status).toBe('running')
    const slotRows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=encounter_id&limit=-1`)).data
    expect(slotRows.map((r: { encounter_id: number }) => String(r.encounter_id))).toEqual([legacy.id])
    await run(gmP, legacy.id, { type: 'end' }, 1)
  })

  it('concurrent adoption of two legacy encounters never yields two writers; End on both is allowed', async () => {
    const a = await legacyLive('Race A')
    const b = await legacyLive('Race B')
    const writes = await Promise.all([run(gmP, a.id, { type: 'advance' }, 0), run(gmP, b.id, { type: 'advance' }, 0)])
    expect(writes.every((r) => !r.ok && r.code === 'legacy-conflict')).toBe(true)
    const ends = await Promise.all([run(gmP, a.id, { type: 'end' }, 0), run(gmP, b.id, { type: 'end' }, 0)])
    expect(ends.every((r) => r.ok)).toBe(true)
    const rows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=id&limit=-1`)).data
    expect(rows).toHaveLength(0)
  })

  it('the list reports which encounters are legacy-live to the GM only', async () => {
    const a = await legacyLive('Report A')
    const gm = await view.listEncounterSummaries(gmP, String(worldId))
    expect(gm.find((e) => e.id === a.id)?.legacy).toBe(true)
    const player = await view.listEncounterSummaries(playerP, String(worldId))
    expect(player.find((e) => e.id === a.id)).toBeUndefined()
    expect(JSON.stringify(player)).not.toContain('legacy')
    await run(gmP, a.id, { type: 'end' }, 0)
  })
})

describe('orphaned rows cannot expose or block anything', () => {
  it('revisions and a slot left behind by an encounter whose entity is gone expose nothing and heal', async () => {
    const id = await newEncounter('Orphan')
    let cur = await rev(id)
    await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)
    cur = await rev(id)
    await run(gmP, id, { type: 'set-initiative', combatantId: cur.state.combatants[0]!.id, initiative: 10 }, cur.revision)
    await run(gmP, id, { type: 'publish', publicTitle: 'Orphan public' }, (await rev(id)).revision)
    expect((await run(gmP, id, { type: 'start' }, (await rev(id)).revision)).ok).toBe(true)

    // Removed outside the app, leaving its revisions and its slot row behind.
    await admin(`/items/entities/${id}`, { method: 'DELETE' })
    expect(await persistence.loadCurrentEncounter(worldId, id)).toBeNull()
    for (const principal of [gmP, ownerP, playerP]) {
      const result = await view.getEncounterView(principal, worldId, id)
      expect(result.available).toBe(false)
      expect(JSON.stringify(result)).not.toContain('Orphan')
      expect(JSON.stringify(await view.listEncounterSummaries(principal, String(worldId)))).not.toContain(id)
    }
    const command = await run(gmP, id, { type: 'advance' }, 1)
    expect(command.ok).toBe(false)
    expect(JSON.stringify(command)).not.toContain('Orphan')
    expect((await slots.listLiveEncounters(worldId)).map((e) => e.id)).not.toContain(id)

    // The orphaned slot is older than the stale window: another encounter reclaims it.
    const rows = (await admin(`/items/encounter_active_slots?filter[world_id][_eq]=${worldId}&fields=id&limit=-1`)).data
    expect(rows).toHaveLength(1)
    await admin(`/items/encounter_active_slots/${rows[0].id}`, { method: 'PATCH', body: JSON.stringify({ acquired_at: new Date(Date.now() - 120_000).toISOString() }) })
    const other = await newEncounter('After orphan')
    await run(gmP, other, { type: 'add-character', characterId: String(pcB) }, (await rev(other)).revision)
    const oc = await rev(other)
    await run(gmP, other, { type: 'set-initiative', combatantId: oc.state.combatants[0]!.id, initiative: 5 }, oc.revision)
    expect((await run(gmP, other, { type: 'start' }, (await rev(other)).revision)).ok).toBe(true)
    await run(gmP, other, { type: 'end' }, (await rev(other)).revision)
  })
})

describe('map scope', () => {
  it('rejects an enemy token from another map without revealing it, and allows a PC with no placement', async () => {
    const id = await newEncounter()
    const foreign = await tokenStore.insertTokenRow({
      worldId: String(worldId), mapId: '6e6e6e6e-0000-4000-8000-0000000000e2', sourceType: 'enemy', sourceRef: 'catalogue:test:x',
      slotKey: `${RUN}:foreign:${rid++}`, name: 'Elsewhere', x: 0, y: 0, size: 10, visibility: 'world', layerId: 'tokens-1', createdByAccountId: randomUUID()
    })
    created.tokens.push(foreign!.id)
    const cur = await rev(id)
    const res = await run(gmP, id, { type: 'add-token', tokenId: foreign!.id }, cur.revision)
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain('e2')
    expect(JSON.stringify(res)).not.toContain('Elsewhere')
    expect((await run(gmP, id, { type: 'add-character', characterId: String(pcA) }, cur.revision)).ok).toBe(true)
    const v = await view.getEncounterView(gmP, worldId, id)
    expect(v.available && v.encounter.unset[0]!.locatable).toBe(false)
  })
})
