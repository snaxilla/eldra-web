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
import { getCatalogueBackedEnemyRows } from './catalogue-entity-bridge'
import { directusServiceRequest } from './directus'
import type { DirectusListResponse, DirectusRow } from './directus-row'
import { isLayerReadable, requireMapReadAccess, type MapVisibilityInfo } from './map-visibility'
import { loadMapLayerStack, type LoadedStack } from './map-layer-stack'
import { deleteTokenRow, insertTokenRow, listTokenRows, updateTokenRow, type MapTokenPatch, type MapTokenRow } from './map-token-store'
import { resolvePlacements } from '../../app/lib/eldra/map-layer-stack'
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
              sheetUrl: source.type === 'character' ? `/worlds/${context.worldId}/entities/${source.ref}/sheet` : '',
              detailLines: source.detailLines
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
      layerId: layer.layerId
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
        canPlace: manager || canControlCharacter(principal, { worldId, entityType: source.entityType, ownerAccountId: source.ownerAccountId })
      })
    }
    members.sort((a, b) => a.name.localeCompare(b.name))
  }

  return { isManager: manager, contexts, selectedKey: selected?.key ?? '', members }
}
