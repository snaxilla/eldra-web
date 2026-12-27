// The Encounter View -- the tracker's read model, built PER VIEWER.
//
// Composes the current encounter (encounter-persistence.ts), the live map
// tokens as THIS viewer may see them (map-tokens.ts listMapTokens -- the same
// map -> layer -> token authorization the map itself uses), the PC entities'
// own visibility, and the active Rules Package's condition catalog. A pure
// READ: nothing here rolls, mutates or caches.
//
// ---------------------------------------------------------------------------
// WHO SEES WHAT
// ---------------------------------------------------------------------------
// MANAGERS (`world.session.run`: Owner/GM) see everything, including each
// enemy's hidden/removed flags, the stored `revision` (for expectedRevision)
// and the encounter's map.
//
// EVERYONE ELSE gets a PROJECTION that contains only combatants they may
// already see. Hidden-ness is DERIVED from live state, never stored: an enemy
// is hidden from a viewer exactly when its token is not in that viewer's
// readable token list; a PC combatant is hidden when the character record is
// not readable. A hidden combatant contributes NOTHING to a player payload:
// no row, no name, no portrait, no initiative, no source id, no location, no
// condition, no hole in any numbering (ids are opaque random strings and the
// client numbers the rows it is given), and no revision counter.
//
// HIDDEN TURNS (a presentation, not perfect concealment): when the current
// turn belongs to a combatant the viewer cannot see, NO row is marked current
// and `turnNote` is 'gm-resolving' -- the previous visible combatant is never
// falsely shown as still acting, and the hidden combatant is never named.
// Limits, documented in encounter-tracker.md: the round counter still
// advances, and the timing of changes can still let a determined player infer
// that something unseen is happening. Players also receive no "next" pointer.
//
// `viewDigest` is a hash of exactly what THIS viewer is shown (never of
// hidden state), used by the client to skip redundant refreshes and by a
// Player's own initiative submission as its stale-view guard.
//
// CONDITION LABELS are resolved here from the active Rules Package's
// `table:conditions.catalog` (unchanged from v1): an unknown id falls back to
// the raw id; it is shown, never rejected.

import { createHash } from 'node:crypto'
import { rowsOf, type DxList } from './encounter-rows'
import {
  turnOrder as orderOf,
  unsetCombatants,
  type StoredCombatant,
  type StoredCondition,
  type StoredEncounterState
} from '../../app/lib/encounters/encounter'
import { can, type Principal } from './authorization'
import { canControlCharacter } from './character-authorization'
import { directusServiceRequest } from './directus'
import {
  loadCurrentEncounter,
  type CurrentEncounter,
  type EncounterEntity
} from './encounter-persistence'
import { listMapTokens } from './map-tokens'
import { listTokenRows } from './map-token-store'
import { mayReadRecord } from './record-visibility'
import { getWorldRuntime } from './world-runtime-service'
import type { MapTokenView } from '../../app/lib/eldra/map-token'
import type {
  EncounterCombatantView, EncounterConditionView, EncounterView, EncounterViewResult
} from '../../app/lib/encounters/view-types'

const CONDITION_CATALOG_TABLE_ID = 'table:conditions.catalog'

export type {
  EncounterCombatantView, EncounterConditionOption, EncounterConditionView, EncounterView, EncounterViewResult
} from '../../app/lib/encounters/view-types'

type CharacterFacts = {
  id: string
  title: string
  visibility: unknown
  ownerAccountId: string | null
  entityType: string
}

export type EncounterFacts = {
  tokens: MapTokenView[]
  characters: Map<string, CharacterFacts>
  catalog: Record<string, string>
  // The active rules package defines the `initiative` role, so rolling works.
  rollingAvailable: boolean
}

async function loadCharacterFacts(worldId: string, ids: string[]): Promise<Map<string, CharacterFacts>> {
  const numeric = [...new Set(ids)].filter((id) => /^\d+$/.test(id))
  const facts = new Map<string, CharacterFacts>()
  if (!numeric.length) return facts
  const res: DxList = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { id: { _in: numeric }, world_id: { _eq: Number(worldId) } },
      limit: -1,
      fields: 'id,title,visibility,owner_account_id,entity_type'
    }
  })
  for (const row of rowsOf(res)) {
    facts.set(String(row.id), {
      id: String(row.id),
      title: String(row.title ?? ''),
      visibility: row.visibility,
      ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null,
      entityType: String(row.entity_type ?? '')
    })
  }
  return facts
}

async function loadRuntimeFacts(worldId: string | number): Promise<{ catalog: Record<string, string>, rollingAvailable: boolean }> {
  const runtime = await getWorldRuntime(worldId)
  if (!runtime.configured || !runtime.ok) return { catalog: {}, rollingAvailable: false }
  const rollingAvailable = Boolean(runtime.runtime.registry.getBySemanticRole('initiative'))
  const table = runtime.runtime.registry.getById(CONDITION_CATALOG_TABLE_ID)
  const catalog: Record<string, string> = {}
  if (table && table.kind === 'table') {
    for (const row of table.rows) {
      if (typeof row.key === 'string' && typeof row.label === 'string' && row.label) catalog[row.key] = row.label
    }
  }
  return { catalog, rollingAvailable }
}

// The tokens THIS viewer may see on the encounter's map. An unreadable map
// (or none) simply yields no tokens -- every enemy is then hidden from them.
async function loadViewerTokens(principal: Principal, worldId: string, mapId: string | null): Promise<MapTokenView[]> {
  if (!mapId) return []
  try {
    return await listMapTokens(principal, worldId, mapId)
  } catch {
    return []
  }
}

export async function loadEncounterFacts(principal: Principal, worldId: string, state: StoredEncounterState): Promise<EncounterFacts> {
  const [tokens, characters, runtimeFacts] = await Promise.all([
    loadViewerTokens(principal, worldId, state.mapId),
    loadCharacterFacts(worldId, state.combatants.filter((c) => c.kind === 'character').map((c) => c.ref)),
    loadRuntimeFacts(worldId)
  ])
  return { tokens, characters, ...runtimeFacts }
}

function resolveCondition(condition: StoredCondition, catalog: Record<string, string>): EncounterConditionView {
  return {
    id: condition.id,
    conditionId: condition.conditionId,
    label: catalog[condition.conditionId] || condition.conditionId,
    duration: condition.duration,
    ...(condition.source ? { source: condition.source } : {})
  }
}

function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}

// Pure: builds the viewer's projection from a state and the facts loaded for
// that viewer. Exported for unit tests.
export function projectEncounter(input: {
  principal: Principal
  worldId: string
  entity: EncounterEntity
  revision: number
  state: StoredEncounterState
  facts: EncounterFacts
}): EncounterView {
  const { principal, worldId, entity, revision, state, facts } = input
  const manager = can(principal, 'world.session.run', { kind: 'world', worldId })
  const tokensById = new Map(facts.tokens.map((t) => [t.id, t]))
  const tokenByCharacter = new Map<string, MapTokenView>()
  for (const token of facts.tokens) {
    if (token.sourceType === 'character' && token.source?.ref) tokenByCharacter.set(token.source.ref, token)
  }

  const projectOne = (combatant: StoredCombatant): EncounterCombatantView | null => {
    const common = {
      combatantId: combatant.id,
      kind: combatant.kind,
      initiative: combatant.initiative,
      isCurrentTurn: state.currentCombatantId === combatant.id,
      conditions: combatant.conditions.map((c) => resolveCondition(c, facts.catalog))
    }

    if (combatant.kind === 'enemy') {
      const token = tokensById.get(combatant.ref)
      if (!token && !manager) return null
      const name = token?.name || combatant.label || 'Enemy'
      return {
        ...common,
        characterId: '',
        characterTitle: name,
        name,
        portraitUrl: token?.artUrl ?? '',
        locatable: Boolean(token),
        tokenId: token?.id ?? '',
        canOpenSheet: false,
        canOpenStatBlock: manager && Boolean(token),
        canSubmitInitiative: false,
        ...(manager
          ? { hidden: token?.visibility === 'private', removedFromMap: !token, initiativeFromRoll: Boolean(combatant.initiativeRollEventId) }
          : {})
      }
    }

    const character = facts.characters.get(combatant.ref)
    const readable = character
      ? mayReadRecord(principal, { worldId, visibility: character.visibility, ownerAccountId: character.ownerAccountId })
      : false
    if (!readable && !manager) return null
    const token = tokenByCharacter.get(combatant.ref)
    const name = character?.title || combatant.label || `Character ${combatant.ref}`
    const controls = character
      ? canControlCharacter(principal, { worldId, entityType: character.entityType, ownerAccountId: character.ownerAccountId })
      : false
    return {
      ...common,
      characterId: combatant.ref,
      characterTitle: name,
      name,
      portraitUrl: token?.artUrl ?? '',
      locatable: Boolean(token),
      tokenId: token?.id ?? '',
      canOpenSheet: Boolean(character) && readable,
      canOpenStatBlock: false,
      canSubmitInitiative: !manager && controls && combatant.initiative === null && state.status !== 'ended',
      ...(manager ? { hidden: false, removedFromMap: false, sourceMissing: !character, initiativeFromRoll: Boolean(combatant.initiativeRollEventId) } : {})
    }
  }

  const order = orderOf(state)
    .map(projectOne)
    .filter((c): c is EncounterCombatantView => c !== null)
  const unset = unsetCombatants(state)
    .map(projectOne)
    .filter((c): c is EncounterCombatantView => c !== null)

  const currentStored = state.combatants.find((c) => c.id === state.currentCombatantId) ?? null
  const currentView = currentStored ? order.find((c) => c.combatantId === currentStored.id) ?? null : null
  const hiddenTurn = !manager && Boolean(currentStored) && !currentView && state.status === 'running'

  let nextCombatant: EncounterCombatantView | null = null
  if (manager && currentView && order.length > 1) {
    nextCombatant = order[(order.findIndex((c) => c.combatantId === currentView.combatantId) + 1) % order.length]!
  }

  const publicTitle = state.published ? (state.publicTitle || entity.title) : null
  const title = manager ? state.title || entity.title : publicTitle || entity.title

  const body = {
    id: entity.id,
    title,
    status: state.status,
    round: state.round,
    published: state.published,
    canManage: manager,
    turnNote: hiddenTurn ? ('gm-resolving' as const) : null,
    turnOrder: order,
    unset,
    combatants: [...order, ...unset],
    currentCombatant: currentView,
    nextCombatant,
    availableConditions: Object.entries(facts.catalog).map(([id, label]) => ({ id, label })),
    rollingAvailable: facts.rollingAvailable
  }

  // The digest covers exactly what this viewer is shown. For a Player that is
  // the filtered projection only -- never a revision or any hidden state.
  const viewDigest = digestOf(manager ? { ...body, revision } : body)

  return {
    ...body,
    viewDigest,
    ...(manager ? { revision, mapId: state.mapId, gmTitle: state.title, publicTitle: state.publicTitle } : {})
  }
}

// May this viewer see this encounter at all?
//   Managers: always. Everyone else: only a PUBLISHED encounter whose entity
//   they may read (the same record-visibility policy every generic list uses).
export function mayViewEncounter(principal: Principal | null, worldId: string, current: CurrentEncounter): boolean {
  if (!principal) return false
  if (can(principal, 'world.session.run', { kind: 'world', worldId })) return true
  if (!can(principal, 'world.read', { kind: 'world', worldId })) return false
  if (!current.state.published) return false
  return mayReadRecord(principal, { worldId, visibility: current.entity.visibility, ownerAccountId: current.entity.ownerAccountId })
}

export async function buildEncounterView(principal: Principal, worldId: string, current: CurrentEncounter): Promise<EncounterView> {
  const facts = await loadEncounterFacts(principal, worldId, current.state)
  return projectEncounter({ principal, worldId, entity: current.entity, revision: current.revision, state: current.state, facts })
}

// The canonical read entry point. `not-found` is returned for a missing
// encounter AND for one the viewer may not see, so existence is never
// confirmed to someone without access.
export async function getEncounterView(
  principal: Principal | null,
  worldId: string | number,
  encounterId: string | number
): Promise<EncounterViewResult> {
  const world = String(worldId)
  const current = await loadCurrentEncounter(world, encounterId)
  if (!current || !principal || !mayViewEncounter(principal, world, current)) {
    return { available: false, reason: 'encounter-not-found' }
  }
  return { available: true, encounter: await buildEncounterView(principal, world, current) }
}

// ---------------------------------------------------------------------------
// Realtime: would a PLAYER's projection change?
// ---------------------------------------------------------------------------
// A conservative, viewer-independent digest of "what any non-manager could
// possibly be shown": every character combatant, and every enemy whose token
// row is `world`-visible (layer audiences can only hide MORE, so counting it
// is the safe side -- a false "changed" costs one refetch, a false "same"
// would hide an update). The current turn counts as a value only if its owner
// is in that set; otherwise it is the constant 'hidden'. Used to decide
// whether a commit is broadcast to everyone or to managers only.
export function publicProjectionDigest(state: StoredEncounterState, publicTokenIds: ReadonlySet<string>): string {
  const isPublic = (c: StoredCombatant) => c.kind === 'character' || publicTokenIds.has(c.ref)
  const keep = state.combatants.filter(isPublic)
  const current = state.combatants.find((c) => c.id === state.currentCombatantId)
  return digestOf({
    status: state.status,
    round: state.round,
    published: state.published,
    publicTitle: state.published ? state.publicTitle : null,
    current: current ? (isPublic(current) ? current.id : 'hidden') : null,
    combatants: keep.map((c) => ({
      id: c.id, kind: c.kind, ref: c.ref, label: c.label, initiative: c.initiative, conditions: c.conditions,
      order: keep.indexOf(c)
    }))
  })
}

export async function publicTokenIdsForMap(mapId: string | null): Promise<Set<string>> {
  if (!mapId) return new Set()
  const rows = await listTokenRows(mapId)
  return new Set(rows.filter((row) => row.visibility === 'world').map((row) => row.id))
}

// ---------------------------------------------------------------------------
// Listing -- the encounters THIS viewer may see (the roster window's picker).
// ---------------------------------------------------------------------------
export type EncounterSummary = {
  id: string
  title: string
  status: StoredEncounterState['status']
  round: number
  published: boolean
  // Managers only.
  mapId?: string | null
  // Managers only: live (running/paused) but never adopted by a write, so it
  // holds no active slot. See encounter-actions.ts (legacy adoption guard).
  legacy?: boolean
}

export async function listEncounterSummaries(principal: Principal, worldId: string): Promise<EncounterSummary[]> {
  const manager = can(principal, 'world.session.run', { kind: 'world', worldId })
  const res: DxList = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { world_id: { _eq: Number(worldId) }, entity_type: { _eq: 'encounter' } },
      fields: 'id,visibility,owner_account_id',
      sort: '-id',
      limit: 100
    }
  })
  const rows = rowsOf(res)
  // Anyone who cannot read the ENTITY never has its state loaded at all.
  const readable = rows.filter((row) =>
    manager || mayReadRecord(principal, { worldId, visibility: row.visibility, ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null }))
  const loaded = await Promise.all(readable.map((row) => loadCurrentEncounter(worldId, String(row.id))))
  const summaries: EncounterSummary[] = []
  for (const current of loaded) {
    if (!current || !mayViewEncounter(principal, worldId, current)) continue
    const state = current.state
    summaries.push({
      id: current.entity.id,
      title: manager ? state.title || current.entity.title : state.publicTitle || current.entity.title,
      status: state.status,
      round: state.round,
      published: state.published,
      ...(manager ? { mapId: state.mapId, legacy: current.revision === 0 && (state.status === 'running' || state.status === 'paused') } : {})
    })
  }
  return summaries
}
