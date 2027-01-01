// Map tokens -- application service: who may see, place, move and remove a
// token, and what each viewer is told about it.
// See .github/docs/architecture/map-tokens.md.
import { createError } from 'h3'
import type { Principal } from './authorization'
import { isWorldOwnerOrGM, mayReadRecord } from './record-visibility'
import { canControlCharacter } from './character-authorization'
import { isOwnableCharacterEntityType } from './character-ownership'
import { getEffectiveCharacterPlacement, listActivePlacementsForCampaign } from './character-campaign-placements'
import { listActiveCampaignMembershipsForAccount, listCampaignsForWorld } from './campaigns'
import { listPartiesForCampaign } from './parties'
import { resolveDisplayNames } from './world-memberships'
import { getCatalogueBackedEnemyRows } from './catalogue-entity-bridge'
import { directusServiceRequest } from './directus'
import type { DirectusListResponse, DirectusRow } from './directus-row'
import { isLayerReadable, requireMapReadAccess, type MapVisibilityInfo } from './map-visibility'
import { loadMapLayerStack, type LoadedStack } from './map-layer-stack'
import { deleteTokenRow, insertTokenRow, listTokenRows, readTokenRowFresh, updateTokenRow, writeTokenHealthGuarded, type MapTokenPatch, type MapTokenRow } from './map-token-store'
import { loadEnemyDetail, sourceMaxHitPoints, type EnemyDetail } from './enemy-detail'
import { resolvePlacements } from '../../app/lib/eldra/map-layer-stack'
import {
  HEALTH_REQUEST_ID_PATTERN,
  applyHealthOp,
  isTokenHealthInitialized,
  parseTokenHealthOp,
  rememberRequestId,
  type TokenHealthState,
  type TokenHealthView
} from '../../app/lib/eldra/map-token-health'
import {
  characterSlotKey,
  clampTokenSize,
  enemyCopyName,
  enemySlotKey,
  isTokenSourceType,
  mayReadToken,
  mayReadTokenSource,
  nextEnemyCopy,
  normalizeTokenName,
  parseTokenCoordinate,
  type MapTokenView,
  type PartyContext,
  type PartyMember,
  type TokenSourceType
} from '../../app/lib/eldra/map-token'

type TokenSource = {
  ref: string
  type: TokenSourceType
  title: string
  summary: string
  imageUrl: string
  visibility: unknown
  ownerAccountId: string | null
  entityType: string
  isEntity: boolean
  detailLines: string[]
}

type TokenContext = {
  principal: Principal
  worldId: string
  mapId: string
  manager: boolean
  mapInfo: MapVisibilityInfo
  stack: LoadedStack
}

const notFound = () => createError({ statusCode: 404, statusMessage: 'Token not found' })
const forbidden = (message: string) => createError({ statusCode: 403, statusMessage: message })

// Only the application's own image routes; never an arbitrary external URL.
function safeImageUrl(value: unknown): string {
  if (typeof value === 'string') {
    if (value.startsWith('/api/assets/') || value.startsWith('/api/5etools-img/')) return value
    return /^[0-9a-f-]{36}$/i.test(value) ? `/api/assets/${value}` : ''
  }
  if (value && typeof value === 'object') {
    const image = value as Record<string, unknown>
    return safeImageUrl(image.image_url ?? image.file_id ?? image.id)
  }
  return ''
}

function blockImageUrl(blocks: Array<{ data?: unknown }> | undefined): string {
  for (const block of blocks ?? []) {
    const url = safeImageUrl((block?.data as Record<string, unknown> | null | undefined)?.image)
    if (url) return url
  }
  return ''
}

async function loadEntitySources(worldId: string, ids: string[]): Promise<Map<string, TokenSource>> {
  const numeric = ids.filter(id => /^\d+$/.test(id))
  const sources = new Map<string, TokenSource>()
  if (!numeric.length) return sources
  const res = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { id: { _in: numeric }, world_id: { _eq: Number(worldId) } },
      limit: -1,
      fields: 'id,title,summary,entity_type,image,visibility,owner_account_id'
    }
  }) as DirectusListResponse
  for (const row of (res?.data ?? []) as DirectusRow[]) {
    const entityType = String(row.entity_type ?? '')
    const type: TokenSourceType | null = isOwnableCharacterEntityType(entityType) ? 'character' : entityType === 'enemy' ? 'enemy' : null
    if (!type) continue
    sources.set(String(row.id), {
      ref: String(row.id),
      type,
      title: String(row.title ?? ''),
      summary: String(row.summary ?? ''),
      imageUrl: safeImageUrl(row.image),
      visibility: row.visibility,
      ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null,
      entityType,
      isEntity: true,
      detailLines: []
    })
  }
  return sources
}

async function loadSources(worldId: string, refs: Array<{ sourceRef: string }>): Promise<Map<string, TokenSource>> {
  const ids = [...new Set(refs.map(item => item.sourceRef))]
  const sources = await loadEntitySources(worldId, ids)
  const catalogue = new Set(ids.filter(id => id.startsWith('catalogue:')))
  if (!catalogue.size) return sources
  for (const row of await getCatalogueBackedEnemyRows(worldId)) {
    if (!catalogue.has(row.id)) continue
    const stats = (row.statblock ?? {}) as Record<string, unknown>
    sources.set(row.id, {
      ref: row.id,
      type: 'enemy',
      title: row.title,
      summary: row.summary || '',
      imageUrl: blockImageUrl(row.blocks),
      visibility: 'private',
      ownerAccountId: null,
      entityType: 'enemy',
      isEntity: false,
      detailLines: [
        ['Armor Class', stats.armor_class],
        ['Hit Points', stats.hit_points_average],
        ['Challenge', stats.challenge_rating]
      ].filter(([, value]) => typeof value === 'number' || typeof value === 'string').map(([label, value]) => `${label}: ${value}`)
    })
  }
  return sources
}

async function openContext(principal: Principal | null, worldId: string, mapId: string): Promise<TokenContext> {
  const mapInfo = await requireMapReadAccess(principal, mapId, worldId)
  return {
    principal: principal!,
    worldId,
    mapId,
    manager: isWorldOwnerOrGM(principal, worldId),
    mapInfo,
    stack: await loadMapLayerStack(mapId)
  }
}

function layerAssignments(context: TokenContext, rows: MapTokenRow[]) {
  return resolvePlacements(context.stack.layers, rows.map(row => ({
    id: row.id,
    contentType: 'tokens' as const,
    hintLayerId: row.layerId,
    createdAt: row.createdAt
  }))).byObject
}

function ownsSource(context: TokenContext, source: TokenSource | undefined): boolean {
  return source?.type === 'character' && source.ownerAccountId === context.principal.accountId
}

// A Player controls a character they own, may control, and that is currently
// assigned to an active Campaign. Checked live on every request.
async function mayControlCharacter(context: TokenContext, source: TokenSource | undefined): Promise<boolean> {
  if (context.manager) return true
  if (!source || !ownsSource(context, source)) return false
  if (!canControlCharacter(context.principal, { worldId: context.worldId, entityType: source.entityType, ownerAccountId: source.ownerAccountId })) return false
  return Boolean(await getEffectiveCharacterPlacement(context.worldId, source.ref))
}

function factsFor(context: TokenContext, row: MapTokenRow, layerId: string, source: TokenSource | undefined) {
  return {
    manager: context.manager,
    ownsSource: ownsSource(context, source),
    layerReadable: isLayerReadable(context.principal, context.mapInfo, layerId),
    tokenVisibility: row.visibility,
    sourceType: row.sourceType,
    sourceReadable: Boolean(source) && mayReadRecord(context.principal, {
      worldId: context.worldId,
      visibility: source!.visibility,
      ownerAccountId: source!.ownerAccountId
    })
  }
}

async function viewsFor(context: TokenContext, rows: MapTokenRow[]): Promise<MapTokenView[]> {
  const assignments = layerAssignments(context, rows)
  const sources = await loadSources(context.worldId, rows)
  const views: MapTokenView[] = []

  for (const row of rows) {
    const placement = assignments.get(row.id)
    if (!placement || row.worldId !== context.worldId) continue
    const source = sources.get(row.sourceRef)
    const facts = factsFor(context, row, placement.layerId, source)
    if (!mayReadToken(facts)) continue

    const locked = context.stack.layers.find(layer => layer.layerId === placement.layerId)?.locked === true
    const controls = row.sourceType === 'character' ? await mayControlCharacter(context, source) : context.manager

    views.push({
      id: row.id,
      layerId: placement.layerId,
      order: placement.index,
      sourceType: row.sourceType,
      name: row.name,
      x: row.x,
      y: row.y,
      size: row.size,
      artUrl: source?.imageUrl ? `/api/worlds/${context.worldId}/maps/${context.mapId}/tokens/${row.id}/art` : '',
      canMove: controls && !locked,
      canManage: context.manager,
      ...(context.manager ? { visibility: row.visibility } : {}),
      ...(source && mayReadTokenSource(facts)
        ? {
            source: {
              ref: source.ref,
              title: source.title,
              summary: source.summary,
              articleUrl: source.isEntity ? `/worlds/${context.worldId}/entities/${source.ref}` : '',
              sheetUrl: source.type === 'character' ? `/worlds/${context.worldId}/characters/${source.ref}/sheet` : '',
              detailLines: source.detailLines,
              ...(source.type === 'character'
                ? { canEditSheet: canControlCharacter(context.principal, { worldId: context.worldId, entityType: source.entityType, ownerAccountId: source.ownerAccountId }) }
                : {})
            }
          }
        : {})
    })
  }
  return views
}

export async function listMapTokens(principal: Principal | null, worldId: string, mapId: string): Promise<MapTokenView[]> {
  const context = await openContext(principal, worldId, mapId)
  return viewsFor(context, await listTokenRows(mapId))
}

async function viewOf(context: TokenContext, row: MapTokenRow): Promise<MapTokenView> {
  const rows = (await listTokenRows(context.mapId)).filter(item => item.id !== row.id)
  const view = (await viewsFor(context, [...rows, row])).find(item => item.id === row.id)
  if (!view) throw notFound()
  return view
}

// The token as this viewer may see it, or 404 -- existence is not disclosed.
async function readableToken(context: TokenContext, tokenId: string) {
  const rows = await listTokenRows(context.mapId)
  const row = rows.find(item => item.id === tokenId && item.worldId === context.worldId)
  if (!row) throw notFound()
  const layerId = layerAssignments(context, rows).get(row.id)?.layerId ?? ''
  const source = (await loadSources(context.worldId, [row])).get(row.sourceRef)
  if (!layerId || !mayReadToken(factsFor(context, row, layerId, source))) throw notFound()
  return { row, layer: context.stack.layers.find(layer => layer.layerId === layerId)!, source }
}

function requireUnlocked(layer: { name: string, locked: boolean }) {
  if (layer.locked) throw createError({ statusCode: 409, statusMessage: 'That token is on a locked layer.' })
}

async function requireControl(context: TokenContext, row: MapTokenRow, source: TokenSource | undefined) {
  const controls = row.sourceType === 'character' ? await mayControlCharacter(context, source) : context.manager
  if (!controls) throw forbidden('You do not control this token.')
}

function destinationLayer(context: TokenContext, requested: unknown) {
  const tokenLayers = context.stack.layers.filter(layer => layer.contentType === 'tokens')
  // Only the Owner/GM chooses a layer; everyone else gets the topmost one
  // they can see.
  const layer = context.manager && typeof requested === 'string' && requested
    ? tokenLayers.find(item => item.layerId === requested)
    : [...tokenLayers].reverse().find(item => isLayerReadable(context.principal, context.mapInfo, item.layerId))
  if (!layer) throw forbidden('Tokens cannot be placed on this map right now.')
  requireUnlocked(layer)
  return layer
}

export async function placeMapToken(
  principal: Principal | null,
  worldId: string,
  mapId: string,
  input: Record<string, unknown>
): Promise<{ token: MapTokenView, created: boolean }> {
  const context = await openContext(principal, worldId, mapId)
  const x = parseTokenCoordinate(input.x)
  const y = parseTokenCoordinate(input.y)
  const sourceRef = typeof input.sourceRef === 'string' ? input.sourceRef : ''
  if (x === null || y === null || !sourceRef || !isTokenSourceType(input.sourceType)) {
    throw createError({ statusCode: 400, statusMessage: 'sourceType, sourceRef, x and y are required' })
  }
  const sourceType = input.sourceType
  // Refused before any lookup: a Player learns nothing about enemy sources.
  if (sourceType === 'enemy' && !context.manager) throw forbidden('Only an Owner or GM can add enemy tokens.')

  const source = (await loadSources(worldId, [{ sourceRef }])).get(sourceRef)
  const sourceMissing = () => createError({ statusCode: 404, statusMessage: sourceType === 'character' ? 'Character not found' : 'Enemy not found' })
  if (!source || source.type !== sourceType) throw sourceMissing()

  if (sourceType === 'character') {
    if (!context.manager && !ownsSource(context, source)) throw forbidden('You can only place your own character.')
    if (!await mayControlCharacter(context, source)) throw forbidden('This character is not currently yours to place.')
  }

  const base = {
    worldId,
    mapId,
    sourceType,
    sourceRef,
    x,
    y,
    size: clampTokenSize(input.size),
    createdByAccountId: context.principal.accountId
  }
  const rows = await listTokenRows(mapId)

  if (sourceType === 'character') {
    const slotKey = characterSlotKey(mapId, sourceRef)
    const reposition = async (existing: MapTokenRow) => {
      const layerId = layerAssignments(context, [existing]).get(existing.id)?.layerId ?? ''
      const layer = context.stack.layers.find(item => item.layerId === layerId)
      if (!layer || (!context.manager && !isLayerReadable(context.principal, context.mapInfo, layerId))) {
        throw forbidden('Tokens cannot be placed on this map right now.')
      }
      requireUnlocked(layer)
      return { token: await viewOf(context, await updateTokenRow(existing.id, { x, y })), created: false }
    }
    const existing = rows.find(row => row.slotKey === slotKey)
    if (existing) return reposition(existing)

    const layer = destinationLayer(context, input.layerId)
    const inserted = await insertTokenRow({
      ...base,
      slotKey,
      name: normalizeTokenName(source.title) || 'Character',
      visibility: context.manager && input.visible === false ? 'private' : 'world',
      layerId: layer.layerId
    })
    if (inserted) return { token: await viewOf(context, inserted), created: true }
    // Lost the race for the slot: the other request's token is the token.
    const winner = (await listTokenRows(mapId)).find(row => row.slotKey === slotKey)
    if (!winner) throw createError({ statusCode: 409, statusMessage: 'The token changed while placing it. Try again.' })
    return reposition(winner)
  }

  const layer = destinationLayer(context, input.layerId)
  // This creature's own health starts from the source's average -- once, now.
  // A source with no usable value starts uninitialized rather than invented.
  const startingHp = sourceMaxHitPoints(await loadEnemyDetail(worldId, sourceRef))
  const health: TokenHealthState = startingHp === null
    ? { maxHp: null, currentHp: null, tempHp: 0 }
    : { maxHp: startingHp, currentHp: startingHp, tempHp: 0 }
  const taken = new Set(rows.map(row => row.slotKey))
  for (let attempt = 0; attempt < 20; attempt++) {
    const copy = nextEnemyCopy(mapId, sourceRef, taken)
    const slotKey = enemySlotKey(mapId, sourceRef, copy)
    const inserted = await insertTokenRow({
      ...base,
      slotKey,
      name: enemyCopyName(normalizeTokenName(source.title) || 'Enemy', copy),
      // Staged privately unless the GM asks for it to be visible.
      visibility: input.visible === true ? 'world' : 'private',
      layerId: layer.layerId,
      health
    })
    if (inserted) return { token: await viewOf(context, inserted), created: true }
    taken.add(slotKey)
  }
  throw createError({ statusCode: 409, statusMessage: 'Could not add another copy. Try again.' })
}

export async function updateMapToken(
  principal: Principal | null,
  worldId: string,
  mapId: string,
  tokenId: string,
  input: Record<string, unknown>
): Promise<MapTokenView> {
  const context = await openContext(principal, worldId, mapId)
  const { row, layer, source } = await readableToken(context, tokenId)
  await requireControl(context, row, source)

  const patch: MapTokenPatch = {}
  if (input.x !== undefined || input.y !== undefined) {
    const x = parseTokenCoordinate(input.x)
    const y = parseTokenCoordinate(input.y)
    if (x === null || y === null) throw createError({ statusCode: 400, statusMessage: 'x and y must both be numbers' })
    patch.x = x
    patch.y = y
  }
  if (input.size !== undefined) patch.size = clampTokenSize(input.size, row.size)
  if (patch.x !== undefined || patch.size !== undefined) requireUnlocked(layer)

  if (input.name !== undefined || input.visibility !== undefined) {
    if (!context.manager) throw forbidden('Only an Owner or GM can rename or reveal a token.')
    if (input.name !== undefined) {
      const name = normalizeTokenName(input.name)
      if (!name) throw createError({ statusCode: 400, statusMessage: 'A token name is required' })
      patch.name = name
    }
    if (input.visibility !== undefined) {
      if (input.visibility !== 'world' && input.visibility !== 'private') {
        throw createError({ statusCode: 400, statusMessage: 'visibility must be world or private' })
      }
      patch.visibility = input.visibility
    }
  }
  if (!Object.keys(patch).length) throw createError({ statusCode: 400, statusMessage: 'Nothing to update' })

  return viewOf(context, await updateTokenRow(row.id, patch))
}

export async function removeMapToken(principal: Principal | null, worldId: string, mapId: string, tokenId: string): Promise<void> {
  const context = await openContext(principal, worldId, mapId)
  const { row, layer, source } = await readableToken(context, tokenId)
  await requireControl(context, row, source)
  requireUnlocked(layer)
  await deleteTokenRow(mapId, row.id)
}

// The source's artwork URL, for a viewer who may see the token. The caller
// streams it, so the source and its file are never named to the viewer.
export async function tokenArtUrl(principal: Principal | null, worldId: string, mapId: string, tokenId: string): Promise<string> {
  const context = await openContext(principal, worldId, mapId)
  const { source } = await readableToken(context, tokenId)
  if (!source?.imageUrl) throw notFound()
  return source.imageUrl
}

// The Campaign/Party roster, filtered by the character visibility policy.
export async function getPartyRail(principal: Principal | null, worldId: string, requestedKey: string) {
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  const manager = isWorldOwnerOrGM(principal, worldId)

  let campaigns = (await listCampaignsForWorld(worldId)).filter(campaign => campaign.status === 'active')
  if (!manager) {
    const mine = new Set<string>()
    for (const key of principal.accountLookupKeys) {
      for (const row of await listActiveCampaignMembershipsForAccount(worldId, key)) mine.add(row.campaignId)
    }
    campaigns = campaigns.filter(campaign => mine.has(campaign.id))
  }

  const contexts: PartyContext[] = []
  const rosters = new Map<string, Awaited<ReturnType<typeof listActivePlacementsForCampaign>>>()
  for (const campaign of campaigns) {
    const roster = await listActivePlacementsForCampaign(campaign.id)
    rosters.set(campaign.id, roster)
    const base = { campaignId: campaign.id, campaignName: campaign.name }
    for (const party of await listPartiesForCampaign(worldId, campaign.id)) {
      if (party.status === 'active') contexts.push({ ...base, key: `${campaign.id}:${party.id}`, partyId: party.id, partyName: party.name })
    }
    if (roster.some(character => !character.partyId)) {
      contexts.push({ ...base, key: `${campaign.id}:`, partyId: null, partyName: null })
    }
  }

  // With several contexts, nothing is assumed until one is chosen.
  const selected = contexts.find(item => item.key === requestedKey) ?? (contexts.length === 1 ? contexts[0]! : null)
  const members: PartyMember[] = []
  if (selected) {
    const roster = (rosters.get(selected.campaignId) ?? []).filter(character => (character.partyId ?? null) === selected.partyId)
    const sources = await loadEntitySources(worldId, roster.map(character => String(character.entityId)))
    // Names are resolved for Owner/GM only: a Player's roster never carries
    // another Account's identity.
    const ownerNames = manager
      ? await resolveDisplayNames([...new Set([...sources.values()].map(source => source.ownerAccountId).filter((id): id is string => Boolean(id)))])
      : new Map<string, string>()
    for (const character of roster) {
      const source = sources.get(String(character.entityId))
      if (!source || source.type !== 'character') continue
      const owned = source.ownerAccountId === principal.accountId
      if (!owned && !mayReadRecord(principal, { worldId, visibility: source.visibility, ownerAccountId: source.ownerAccountId })) continue
      members.push({
        entityId: source.ref,
        name: source.title,
        imageUrl: source.imageUrl,
        summary: source.summary,
        canPlace: manager || canControlCharacter(principal, { worldId, entityType: source.entityType, ownerAccountId: source.ownerAccountId }),
        ...(manager
          ? { owner: source.ownerAccountId ? { accountId: source.ownerAccountId, displayName: ownerNames.get(source.ownerAccountId) || 'Unknown member' } : null }
          : {})
      })
    }
    members.sort((a, b) => a.name.localeCompare(b.name))
  }

  return { isManager: manager, contexts, selectedKey: selected?.key ?? '', members }
}


// ---- Encounter-private enemy information (Owner/GM only) --------------------
//
// The Enemies CATALOGUE is readable by any world reader (enemies.get.ts). That
// is a statement about the reference library. A PLACED enemy is different: its
// stat block, its current health and whether it is even revealed belong to the
// encounter. A visible token never grants any of it; only the Owner/GM, and
// only through the routes below.

async function managerEnemyToken(principal: Principal | null, worldId: string, mapId: string, tokenId: string) {
  const context = await openContext(principal, worldId, mapId)
  const { row, source } = await readableToken(context, tokenId)
  if (!context.manager) throw forbidden('Only an Owner or GM can see an enemy\'s stat block or health.')
  if (row.sourceType !== 'enemy') throw notFound()
  return { context, row, source }
}

export type EnemyTokenStatBlock = Pick<EnemyDetail, 'title' | 'summary' | 'imageUrl' | 'statblock' | 'actions' | 'monsterProfile'> & { tokenName: string }

export async function getEnemyTokenStatBlock(principal: Principal | null, worldId: string, mapId: string, tokenId: string): Promise<EnemyTokenStatBlock> {
  const { row } = await managerEnemyToken(principal, worldId, mapId, tokenId)
  const detail = await loadEnemyDetail(worldId, row.sourceRef)
  if (!detail) throw createError({ statusCode: 404, statusMessage: 'The enemy this token places is no longer available.' })
  return {
    tokenName: row.name,
    title: detail.title,
    summary: detail.summary,
    imageUrl: detail.imageUrl,
    statblock: detail.statblock,
    actions: detail.actions,
    monsterProfile: detail.monsterProfile
  }
}

async function healthView(worldId: string, row: MapTokenRow): Promise<TokenHealthView> {
  const initialized = isTokenHealthInitialized(row.health)
  // The source is consulted only to OFFER a starting value, and only while
  // this placement has none of its own.
  const sourceMaxHp = initialized ? null : sourceMaxHitPoints(await loadEnemyDetail(worldId, row.sourceRef))
  return { ...row.health, initialized, revision: row.hpRevision, sourceMaxHp }
}

export async function getEnemyTokenHealth(principal: Principal | null, worldId: string, mapId: string, tokenId: string): Promise<TokenHealthView> {
  const { row } = await managerEnemyToken(principal, worldId, mapId, tokenId)
  const fresh = await readTokenRowFresh(row.id)
  if (!fresh) throw notFound()
  return healthView(worldId, fresh)
}

// One writer per token at a time within this application instance. Combined
// with the revision guard in the store, a change is a read-modify-write that no
// other change in this process can interleave with.
const healthLocks = new Map<string, Promise<unknown>>()

async function withHealthLock<T>(tokenId: string, work: () => Promise<T>): Promise<T> {
  const previous = healthLocks.get(tokenId) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(work)
  const tail = run.catch(() => undefined)
  healthLocks.set(tokenId, tail)
  try {
    return await run
  } finally {
    if (healthLocks.get(tokenId) === tail) healthLocks.delete(tokenId)
  }
}

const HEALTH_WRITE_ATTEMPTS = 5

export async function applyEnemyTokenHealth(
  principal: Principal | null,
  worldId: string,
  mapId: string,
  tokenId: string,
  body: unknown
): Promise<{ health: TokenHealthView, applied: boolean }> {
  const { row: seen } = await managerEnemyToken(principal, worldId, mapId, tokenId)
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const requestId = typeof input.requestId === 'string' ? input.requestId : ''
  if (!HEALTH_REQUEST_ID_PATTERN.test(requestId)) throw createError({ statusCode: 400, statusMessage: 'requestId is required' })
  const change = parseTokenHealthOp(input)
  if (!change) throw createError({ statusCode: 400, statusMessage: 'Unrecognized or invalid health change' })
  const expectedRevision = Number.isInteger(input.expectedRevision) ? Number(input.expectedRevision) : null

  return withHealthLock(seen.id, async () => {
    for (let attempt = 0; attempt < HEALTH_WRITE_ATTEMPTS; attempt++) {
      const row = await readTokenRowFresh(seen.id)
      if (!row) throw notFound()
      // A retry of a change that already landed: report where things stand.
      if (row.hpRequestIds.includes(requestId)) return { health: await healthView(worldId, row), applied: false }
      // An absolute edit made against a stale screen is refused, not merged.
      if (expectedRevision !== null && expectedRevision !== row.hpRevision && (change.op === 'set-current' || change.op === 'set-temp' || change.op === 'set-max')) {
        throw createError({ statusCode: 409, statusMessage: 'This enemy\'s health changed since you opened it. Review the new value and try again.', data: { health: await healthView(worldId, row) } })
      }
      const sourceMax = change.op === 'init-from-source' ? sourceMaxHitPoints(await loadEnemyDetail(worldId, row.sourceRef)) : null
      const result = applyHealthOp(row.health, change, sourceMax)
      if (!result.ok) throw createError({ statusCode: 422, statusMessage: result.reason })
      const written = await writeTokenHealthGuarded(row.id, row.hpRevision, {
        health: result.state,
        hpRequestIds: rememberRequestId(row.hpRequestIds, requestId)
      })
      if (written) return { health: await healthView(worldId, written), applied: true }
    }
    throw createError({ statusCode: 409, statusMessage: 'This enemy\'s health is being changed elsewhere. Try again.' })
  })
}
