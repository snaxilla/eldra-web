// "Reveal linked map and article with this pin."
//
// When a pin's own setting is ON, a GM Reveal to Players also reveals its DIRECT
// associations -- the one map it links to and the one article it links to --
// and nothing else. Never recursive: not the article's children or relations,
// not the linked map's layers, tokens or pins, not GM-only article sections
// (restricted blocks stay restricted: only the whole-article audience changes)
// and not private map layers/objects (only `maps.visibility` changes).
//
// No parallel permission model: this reuses the existing audience stores
// (`maps.visibility` and the `article_override` block's `data.audience`) and the
// same Owner/GM write bar every existing visibility control uses. Each target is
// authorized, world-checked and verified INDEPENDENTLY, so one refusal never
// hides another and a pin can never be a route to change something its actor
// could not change directly.
import { createError } from 'h3'
import type { Principal } from './authorization'
import { directusServiceRequest } from './directus'
import { setMapVisibility } from './map-data'
import { requireMapVisibilityWriteAccess } from './map-visibility'
import { isWorldOwnerOrGM, normalizeRecordVisibility } from './record-visibility'
import { isWorldArticleEligibleEntityType, worldArticleAudienceFromStored, worldArticleAudienceToStored } from '../../app/lib/eldra/world-article-audience'
import { rowOf, rowsOf, recordOf } from './encounter-rows'
import { effectiveLinkedMap } from './map-pins'

export type LinkedRevealState =
  | 'already-visible'
  | 'will-reveal'
  | 'revealed'
  | 'failed'
  | 'blocked'
  | 'not-applicable'

export type LinkedRevealTarget = {
  kind: 'map' | 'article'
  id: string
  title: string
  state: LinkedRevealState
  message?: string
}

export type PinRevealContext = {
  pinId: string
  mapId: string
  worldId: string
  entityId: string | null
  linkedMapId: string | null
  revealLinkedContent: boolean
}

export async function loadPinRevealContext(pinId: string): Promise<PinRevealContext> {
  const pin = rowOf(await directusServiceRequest(`/items/map_pins/${pinId}`, { method: 'GET', query: { fields: '*' } }).catch(() => null))
  const mapId = String(pin?.map_id ?? '')
  if (!pin || !mapId) throw createError({ statusCode: 404, statusMessage: 'Pin not found' })

  const map = rowOf(await directusServiceRequest(`/items/maps/${mapId}`, { method: 'GET', query: { fields: 'id,world' } }).catch(() => null))
  const worldId = String(map?.world ?? '')
  if (!worldId) throw createError({ statusCode: 404, statusMessage: 'Map not found' })

  const entityId = pin.entity_id ? String(pin.entity_id) : null
  // The destination the pin actually opens: its own link, else the article's.
  let articleMapId: unknown = null
  if (!pin.linked_map_id && entityId) {
    const core = rowsOf(await directusServiceRequest('/items/block_instances', {
      method: 'GET', query: { filter: { _and: [{ entity_id: { _eq: entityId } }, { block_key: { _eq: 'location_core' } }] }, fields: 'id,data', limit: 1 }
    }).catch(() => null))[0]
    const data = recordOf(core?.data) ?? {}
    articleMapId = data.linkedMapId ?? data.linked_map_id ?? null
  }

  return {
    pinId: String(pin.id),
    mapId,
    worldId,
    entityId,
    linkedMapId: effectiveLinkedMap(pin.linked_map_id ? String(pin.linked_map_id) : null, articleMapId).id,
    // NULL (a pin that predates the setting) is OFF.
    revealLinkedContent: pin.reveal_linked_content === true
  }
}

// ---- state readers (authoritative, never trusting a client) ----------------

async function readMapTarget(mapId: string, worldId: string) {
  const rows = rowsOf(await directusServiceRequest('/items/maps', {
    method: 'GET', query: { filter: { id: { _eq: mapId } }, fields: 'id,world,title,visibility', limit: 1 }
  }).catch(() => null))
  const row = rows[0]
  if (!row) return { status: 'missing' as const }
  if (String(row.world ?? '') !== worldId) return { status: 'foreign' as const }
  return {
    status: 'ok' as const,
    title: String(row.title || 'Untitled Map'),
    visible: normalizeRecordVisibility(row.visibility) !== 'private'
  }
}

async function readArticleTarget(entityId: string, worldId: string) {
  const rows = rowsOf(await directusServiceRequest('/items/entities', {
    method: 'GET', query: { filter: { id: { _eq: entityId } }, fields: 'id,world_id,title,entity_type,visibility,owner_account_id', limit: 1 }
  }).catch(() => null))
  const row = rows[0]
  if (!row) return { status: 'missing' as const }
  if (String(row.world_id ?? '') !== worldId) return { status: 'foreign' as const }

  const blocks = rowsOf(await directusServiceRequest('/items/block_instances', {
    method: 'GET', query: { filter: { _and: [{ entity_id: { _eq: entityId } }, { block_key: { _eq: 'article_override' } }] }, fields: 'id,data', limit: 1 }
  }).catch(() => null))
  const block = blocks[0] ?? null

  const eligible = isWorldArticleEligibleEntityType(row.entity_type)
  const audience = worldArticleAudienceFromStored((recordOf(block?.data) ?? {}).audience)
  // A record is readable by an ordinary Player when its own visibility is not
  // private (unowned private is GM-only) AND, for a world article, its
  // whole-article audience is open.
  const recordOpen = normalizeRecordVisibility(row.visibility) !== 'private'
  const audienceOpen = !eligible || audience.mode === 'world'
  return {
    status: 'ok' as const,
    title: String(row.title || 'Untitled'),
    eligible,
    recordOpen,
    audienceOpen,
    visible: recordOpen && audienceOpen,
    block
  }
}

// ---- plan (what a Reveal WOULD do) and apply --------------------------------

export async function planLinkedReveal(ctx: PinRevealContext, principal: Principal | null): Promise<LinkedRevealTarget[]> {
  const targets: LinkedRevealTarget[] = []
  const manager = isWorldOwnerOrGM(principal, ctx.worldId)

  if (ctx.linkedMapId) {
    const map = await readMapTarget(ctx.linkedMapId, ctx.worldId)
    if (map.status === 'ok') {
      targets.push({
        kind: 'map', id: ctx.linkedMapId, title: map.title,
        state: map.visible ? 'already-visible' : (manager ? 'will-reveal' : 'blocked'),
        ...(map.visible || manager ? {} : { message: 'You may not change this map\'s visibility.' })
      })
    } else if (map.status === 'foreign') {
      // Never name a map from another World.
      targets.push({ kind: 'map', id: ctx.linkedMapId, title: 'Linked map', state: 'blocked', message: 'The linked map belongs to a different World and was not changed.' })
    }
  }

  if (ctx.entityId) {
    const article = await readArticleTarget(ctx.entityId, ctx.worldId)
    if (article.status === 'ok') {
      if (article.visible) {
        targets.push({ kind: 'article', id: ctx.entityId, title: article.title, state: 'already-visible' })
      } else if (!article.recordOpen) {
        targets.push({ kind: 'article', id: ctx.entityId, title: article.title, state: 'blocked', message: 'This article\'s record is private. Change it from the article itself.' })
      } else if (!manager) {
        targets.push({ kind: 'article', id: ctx.entityId, title: article.title, state: 'blocked', message: 'You may not change this article\'s visibility.' })
      } else {
        targets.push({ kind: 'article', id: ctx.entityId, title: article.title, state: 'will-reveal' })
      }
    } else if (article.status === 'foreign') {
      targets.push({ kind: 'article', id: ctx.entityId, title: 'Linked article', state: 'blocked', message: 'The linked article belongs to a different World and was not changed.' })
    }
  }

  return targets
}

export async function applyLinkedReveal(ctx: PinRevealContext, principal: Principal | null): Promise<LinkedRevealTarget[]> {
  const plan = await planLinkedReveal(ctx, principal)
  const result: LinkedRevealTarget[] = []

  for (const target of plan) {
    if (target.state !== 'will-reveal') { result.push(target); continue }

    try {
      if (target.kind === 'map') {
        // The same Owner/GM bar as the map's own visibility control, and the
        // same World-ownership check, applied to THIS target.
        await requireMapVisibilityWriteAccess(principal, ctx.worldId, target.id)
        await setMapVisibility(target.id, 'world')
        const after = await readMapTarget(target.id, ctx.worldId)
        result.push(after.status === 'ok' && after.visible
          ? { ...target, state: 'revealed' }
          : { ...target, state: 'failed', message: 'The map is still private after the change.' })
      } else {
        if (!isWorldOwnerOrGM(principal, ctx.worldId)) {
          result.push({ ...target, state: 'blocked', message: 'You may not change this article\'s visibility.' })
          continue
        }
        const current = await readArticleTarget(target.id, ctx.worldId)
        if (current.status !== 'ok') { result.push({ ...target, state: 'failed', message: 'The article could not be read.' }); continue }
        // Merge: only the whole-article audience changes. The markdown (including
        // GM-only restricted blocks), theme and sidebar are left exactly as saved.
        const data = { ...(recordOf(current.block?.data) ?? {}), audience: worldArticleAudienceToStored({ mode: 'world' }) }
        if (current.block?.id) {
          await directusServiceRequest(`/items/block_instances/${current.block.id}`, { method: 'PATCH', body: { data } })
        } else {
          await directusServiceRequest('/items/block_instances', {
            method: 'POST',
            body: { entity_id: Number(target.id), block_key: 'article_override', label: 'Article Override', sort: 999, data }
          })
        }
        const after = await readArticleTarget(target.id, ctx.worldId)
        result.push(after.status === 'ok' && after.visible
          ? { ...target, state: 'revealed' }
          : { ...target, state: 'failed', message: 'The article is still private after the change.' })
      }
    } catch (error) {
      const message = String((error as { statusMessage?: string })?.statusMessage || (error as Error)?.message || 'The change failed.')
      result.push({ ...target, state: 'failed', message })
    }
  }

  return result
}

// Complete only when nothing the pin links to is still private to Players.
export function linkedRevealComplete(targets: readonly LinkedRevealTarget[]): boolean {
  return targets.every((target) => target.state === 'already-visible' || target.state === 'revealed' || target.state === 'not-applicable')
}
