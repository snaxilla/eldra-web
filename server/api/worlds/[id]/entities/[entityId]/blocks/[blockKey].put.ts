import { requireCapability } from '../../../../../../utils/authorization'
import { isWorldOwnerOrGM } from '../../../../../../utils/record-visibility'
import { articleContainsRestrictedBlock } from '../../../../../../utils/article-restricted-blocks'

function baseUrl() {
  return (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
}

function token() {
  return process.env.DIRECTUS_TOKEN || ''
}

async function dxFetch(path: string, options: RequestInit = {}) {
  const res = await fetch(`${baseUrl()}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token()}`,
      ...(typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  })

  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch {}

  if (!res.ok) {
    throw createError({
      statusCode: res.status,
      statusMessage: json?.errors?.[0]?.message || json?.message || text || `Directus error (${res.status})`
    })
  }

  return json
}

export default defineEventHandler(async (event) => {
  const worldId = Number(getRouterParam(event, 'id') || 0)
  const entityId = Number(getRouterParam(event, 'entityId') || 0)
  const blockKey = String(getRouterParam(event, 'blockKey') || '')
  const body = await readBody(event)

  if (!worldId || !entityId || !blockKey) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world, entity, or block key' })
  }

  // PHASE 2C.2B / 2C.2C -- two AUTHORITATIVE character blocks are never written
  // through this generic endpoint:
  //   catalogue_selection -- creation-owned identity (species, class, background).
  //   progression          -- evolved state (class level, subclass, acquired feats).
  // A generic write could bypass the authority that governs them: progression
  // plan validation, Confirm, feat category/variant filtering, feat prerequisites,
  // subclass legality, level progression, and canonical acquisition keys. Creation
  // now writes progression too, so the same bypass would open immediately after
  // a character is made. Future class/species/background changes, level changes,
  // subclass respec, and feat acquisition/removal must use dedicated authoritative
  // workflows that update every dependent block together. This is an explicit
  // list, not a Fighter- or feature-specific rule.
  const AUTHORITATIVE_BLOCKS = ['catalogue_selection', 'progression'] as const
  if ((AUTHORITATIVE_BLOCKS as readonly string[]).includes(blockKey)) {
    throw createError({
      statusCode: 403,
      statusMessage: `${blockKey} is authoritative and cannot be changed through the generic block endpoint`
    })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId: String(worldId) })

  const entityRes = await dxFetch(`/items/entities/${entityId}?fields=id,world_id`)
  const entity = entityRes?.data

  if (!entity || Number(entity.world_id) !== worldId) {
    throw createError({ statusCode: 404, statusMessage: 'Entity not found in this world' })
  }

  const data = body?.data && typeof body.data === 'object' ? body.data : {}

  const params = new URLSearchParams()
  params.set('filter[entity_id][_eq]', String(entityId))
  params.set('filter[block_key][_eq]', blockKey)
  params.append('fields[]', 'id')
  params.append('fields[]', 'data')
  params.set('limit', '1')

  const existingRes = await dxFetch(`/items/block_instances?${params.toString()}`)
  const existing = Array.isArray(existingRes?.data) ? existingRes.data[0] : null

  // Restricted Article Blocks pass: two directions, both refused outright
  // (no merge system) for a non-Owner/GM principal (Worldbuilder included),
  // scoped to `article_override` only -- every other block key, and an
  // article with no Restricted Block on either side, is unaffected:
  //
  // 1. The STORED markdown already contains a Restricted Block. A
  //    non-Owner/GM is only ever shown a FILTERED view of it (see
  //    entities/[entityId].get.ts and article-restricted-blocks.ts's
  //    header), so letting them save over it here would silently erase
  //    whatever their own view omitted.
  // 2. The INCOMING markdown contains a Restricted Block the stored
  //    version does NOT. The Insert-menu control that places one is
  //    already gated client-side to Owner/GM only
  //    (world-article-audience-eligibility.ts), but that is UI only --
  //    without this check a non-Owner/GM could still hand-craft a request
  //    body containing the `data-eldra-restricted-block` marker directly
  //    and add (and set the audience of) a brand-new Restricted Block on
  //    an otherwise-plain article this capability lets them edit freely.
  if (blockKey === 'article_override' && !isWorldOwnerOrGM(principal, worldId)) {
    if (articleContainsRestrictedBlock(existing?.data?.markdown)) {
      throw createError({
        statusCode: 403,
        statusMessage: 'This article contains a restricted block and can only be edited by the World Owner or GM'
      })
    }
    if (articleContainsRestrictedBlock(data?.markdown)) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Only the World Owner or GM can add a restricted block to an article'
      })
    }
  }

  let saved: any

  if (existing?.id) {
    saved = (await dxFetch(`/items/block_instances/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data })
    }))?.data
  } else {
    saved = (await dxFetch('/items/block_instances', {
      method: 'POST',
      body: JSON.stringify({
        entity_id: entityId,
        block_key: blockKey,
        label: blockKey.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase()),
        sort: 999,
        data
      })
    }))?.data
  }

  return { success: true, block: saved }
})
