// The full presentation data of ONE enemy -- the same shape the Enemies page
// renders (statblock, actions, monsterProfile, blocks), loaded for a single
// source reference. Used only by manager-authorized, encounter-private routes
// (the map's enemy stat block and health initialization); it is NOT an access
// decision itself and applies no visibility of its own.
//
// Access to the Enemies CATALOGUE (enemies.get.ts: any world reader) and
// access to an ENCOUNTER-PRIVATE enemy (a placed token the GM has not revealed,
// its health, its stat block on the map) are different things. See
// map-tokens.md, "Catalogue access versus encounter-private information".
import { directusServiceRequest } from './directus'
import type { DirectusRow } from './directus-row'
import { getCatalogueBackedEnemyRows } from './catalogue-entity-bridge'
import { extractImageUrl, withResolvedCatalogueEnemyImages } from '../api/worlds/[id]/enemies.get'
import { usableSourceHitPoints } from '../../app/lib/eldra/map-token-health'

export type EnemyDetail = {
  id: string
  title: string
  summary: string
  imageUrl: string | null
  blocks: unknown[]
  statblock: DirectusRow | null
  actions: DirectusRow[]
  monsterProfile: DirectusRow | null
}

async function listWhere(collection: string, entityId: string): Promise<DirectusRow[]> {
  const res = await directusServiceRequest(`/items/${collection}`, {
    method: 'GET',
    query: { filter: { entity_id: { _eq: Number(entityId) } }, limit: -1, fields: '*' }
  }) as { data?: DirectusRow[] }
  return Array.isArray(res?.data) ? res.data : []
}

export async function loadEnemyDetail(worldId: string, ref: string): Promise<EnemyDetail | null> {
  if (ref.startsWith('catalogue:')) {
    const rows = withResolvedCatalogueEnemyImages(await getCatalogueBackedEnemyRows(worldId))
    const row = rows.find(item => item.id === ref)
    if (!row) return null
    return {
      id: row.id,
      title: row.title,
      summary: row.summary || '',
      imageUrl: typeof row.imageUrl === 'string' ? row.imageUrl : null,
      blocks: row.blocks,
      statblock: row.statblock,
      actions: row.actions as DirectusRow[],
      monsterProfile: row.monsterProfile
    }
  }
  if (!/^\d+$/.test(ref)) return null

  const entityRes = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { _and: [{ id: { _eq: Number(ref) } }, { world_id: { _eq: Number(worldId) } }, { entity_type: { _eq: 'enemy' } }] },
      limit: 1,
      fields: 'id,title,summary,image'
    }
  }) as { data?: DirectusRow[] }
  const entity = entityRes?.data?.[0]
  if (!entity) return null

  const [statblocks, actions, profiles, blocks] = await Promise.all([
    listWhere('entity_statblocks', ref),
    listWhere('entity_actions', ref),
    listWhere('monster_profiles', ref),
    listWhere('block_instances', ref)
  ])
  const derivedImageUrl = extractImageUrl(blocks)
  return {
    id: String(entity.id),
    title: String(entity.title ?? ''),
    summary: String(entity.summary || ''),
    imageUrl: entity.image ? `/api/assets/${entity.image}` : derivedImageUrl,
    blocks,
    statblock: statblocks[0] ?? null,
    actions: actions.sort((a, b) => String(a.action_type).localeCompare(String(b.action_type)) || Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)),
    monsterProfile: profiles[0] ?? null
  }
}

// The hit points a new placement may start from. Null (never a guess) when the
// source carries no usable average.
export function sourceMaxHitPoints(detail: Pick<EnemyDetail, 'statblock'> | null): number | null {
  const stats = detail?.statblock
  return usableSourceHitPoints(stats?.hit_points_average ?? stats?.hitPointsAverage)
}
