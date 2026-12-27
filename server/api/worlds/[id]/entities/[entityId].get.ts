import fs from 'node:fs'
import { requireCapability } from '../../../../utils/authorization'
import { directusServiceRequest } from '../../../../utils/directus'
import { mayReadRecord } from '../../../../utils/record-visibility'
import { collectionSummaryDisplayType, collectionSummaryFacet, collectionSummaryMetaLines } from '../../../../utils/entity-collection-summary'
import { filterArticleOverrideBlocks } from '../../../../utils/article-restricted-blocks'
import { mayReadWorldArticle } from '../../../../utils/world-article-visibility'

const RACE_FLUFF_FILE = '/opt/eldra/datasets/5etools-src/data/fluff-races.json'

function readJsonSafe(filePath: string) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function sourceFromSlug(slug: string) {
  const parts = String(slug || '').split('-')
  const last = parts[parts.length - 1]
  return last ? last.toUpperCase() : ''
}

function raceFluffImageUrl(entity: any) {
  const type = String(entity?.entity_type || '').toLowerCase()
  if (type !== 'species' && type !== 'race') return null

  const source = sourceFromSlug(entity?.slug)
  const title = String(entity?.title || '').trim().toLowerCase()
  const fluff = readJsonSafe(RACE_FLUFF_FILE)
  const list = Array.isArray(fluff?.raceFluff) ? fluff.raceFluff : []

  const preferred =
    list.find((item: any) =>
      String(item?.name || '').trim().toLowerCase() === title &&
      String(item?.source || '').toUpperCase() === source &&
      Array.isArray(item?.images) &&
      item.images.length
    ) ||
    list.find((item: any) =>
      String(item?.name || '').trim().toLowerCase() === title &&
      Array.isArray(item?.images) &&
      item.images.length
    )

  const image = Array.isArray(preferred?.images) ? preferred.images[0] : null
  const imagePath = image?.href?.path

  return imagePath ? `/api/5etools-img/${imagePath}` : null
}

function clean5eText(value: any) {
  return String(value ?? '')
    .replace(/\{@([^} ]+) ([^}|]+)(?:\|[^}]*)?\}/g, '$2')
    .replace(/\{@([^}]+)\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function entriesToMarkdown(value: any): string {
  if (!value) return ''

  if (typeof value === 'string') return clean5eText(value)

  if (Array.isArray(value)) {
    return value.map(entriesToMarkdown).filter(Boolean).join('\n\n')
  }

  if (typeof value === 'object') {
    const parts: string[] = []

    if (value.name) parts.push(`## ${clean5eText(value.name)}`)
    if (value.entries) parts.push(entriesToMarkdown(value.entries))
    if (value.items) parts.push(entriesToMarkdown(value.items))

    return parts.filter(Boolean).join('\n\n')
  }

  return clean5eText(value)
}

function raceFluffRecord(entity: any) {
  const type = String(entity?.entity_type || '').toLowerCase()
  if (type !== 'species' && type !== 'race') return null

  const source = sourceFromSlug(entity?.slug)
  const title = String(entity?.title || '').trim().toLowerCase()
  const fluff = readJsonSafe(RACE_FLUFF_FILE)
  const list = Array.isArray(fluff?.raceFluff) ? fluff.raceFluff : []

  return (
    list.find((item: any) =>
      String(item?.name || '').trim().toLowerCase() === title &&
      String(item?.source || '').toUpperCase() === source
    ) ||
    list.find((item: any) =>
      String(item?.name || '').trim().toLowerCase() === title
    ) ||
    null
  )
}

function raceFluffMarkdown(entity: any) {
  const record = raceFluffRecord(entity)
  return entriesToMarkdown(record?.entries || '').trim()
}

const SPELL_FLUFF_DIR = '/opt/eldra/datasets/5etools-src/data/spells'

function spellFluffImageUrl(entity: any) {
  if (String(entity?.entity_type || '').toLowerCase() !== 'spell') return null

  const source = sourceFromSlug(entity?.slug)
  if (!source) return null

  const fluff = readJsonSafe(`${SPELL_FLUFF_DIR}/fluff-spells-${source.toLowerCase()}.json`)
  const list = Array.isArray(fluff?.spellFluff) ? fluff.spellFluff : []
  const title = String(entity?.title || '').trim().toLowerCase()

  const found = list.find((item: any) =>
    String(item?.name || '').trim().toLowerCase() === title &&
    Array.isArray(item?.images) &&
    item.images.length
  )

  const imagePath = found?.images?.[0]?.href?.path
  return imagePath ? `/api/5etools-img/${imagePath}` : null
}

function extractImageUrl(entity: any, blocks: any[] = []) {
  if (entity?.image) {
    if (typeof entity.image === 'string') return `/api/assets/${entity.image}`
    if (typeof entity.image === 'object') {
      if (entity.image.image_url) return entity.image.image_url
      if (entity.image.file_id) return `/api/assets/${entity.image.file_id}`
      if (entity.image.id) return `/api/assets/${entity.image.id}`
    }
  }

  for (const block of blocks) {
    const image = block?.data?.image

    if (!image) continue

    if (typeof image === 'string') {
      return `/api/assets/${image}`
    }

    if (typeof image === 'object') {
      if (image.image_url) return image.image_url
      if (image.file_id) return `/api/assets/${image.file_id}`
      if (image.id) return `/api/assets/${image.id}`
    }
  }

  return null
}

export default defineEventHandler(async (event) => {
  const worldId = Number(getRouterParam(event, 'id') || 0)
  const entityId = Number(getRouterParam(event, 'entityId') || 0)

  if (!worldId || !entityId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world or entity id'
    })
  }

  // World Read Authorization pass. This route already correctly checks
  // `entity.world_id !== worldId` below (a World B entity id never
  // resolves through a World A route) -- that check is unchanged. What it
  // never checked is WHO may ask at all: no `requireCapability` call, no
  // read of `event.context.principal`, so any authenticated account could
  // fetch any entity it could correctly guess a (worldId, entityId) pair
  // for. A protected list does not secure an unprotected detail route.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId: String(worldId) })

  const entityRes = await directusServiceRequest(`/items/entities/${entityId}`, {
    method: 'GET',
    query: {
      fields: '*'
    }
  })

  const entity = entityRes?.data || null

  if (!entity || Number(entity.world_id) !== worldId) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Entity not found in this world'
    })
  }

  // Encounters (and their stored state) are served ONLY by the encounter
  // routes, which project them per viewer. Never through the generic detail
  // route, whose raw `blocks` would expose hidden combatants.
  if (String(entity.entity_type) === 'encounter') {
    throw createError({
      statusCode: 404,
      statusMessage: 'Entity not found in this world'
    })
  }

  // READ-VISIBILITY POLICY pass -- same 404 the world-mismatch check
  // above already uses, deliberately: a 403 here would confirm "this
  // entity exists, you just can't read it," which the existing
  // wrong-World case was already careful to avoid leaking.
  if (!mayReadRecord(principal, { worldId, visibility: entity.visibility, ownerAccountId: entity.owner_account_id })) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Entity not found in this world'
    })
  }

  const [blocksRes, statblockRes, actionsRes, monsterProfileRes] = await Promise.all([
    directusServiceRequest('/items/block_instances', {
      method: 'GET',
      query: {
        filter: {
          entity_id: { _eq: entityId }
        },
        sort: 'sort',
        limit: -1,
        fields: '*'
      }
    }),
    directusServiceRequest('/items/entity_statblocks', {
      method: 'GET',
      query: {
        filter: {
          entity_id: { _eq: entityId }
        },
        limit: 1,
        fields: '*'
      }
    }),
    directusServiceRequest('/items/entity_actions', {
      method: 'GET',
      query: {
        filter: {
          entity_id: { _eq: entityId }
        },
        sort: 'action_type,sort_order',
        limit: -1,
        fields: '*'
      }
    }),
    directusServiceRequest('/items/monster_profiles', {
      method: 'GET',
      query: {
        filter: {
          entity_id: { _eq: entityId }
        },
        limit: 1,
        fields: '*'
      }
    })
  ])

  const rawBlocks = Array.isArray(blocksRes?.data) ? blocksRes.data : []

  // GM-only articles by default pass. Checked against the RAW blocks
  // (before Restricted Block filtering below) and BEFORE it, so "a
  // Restricted Block grant never opens an unreadable article" holds
  // structurally. Same 404 (not 403) as the visibility check above, for
  // the same reason: don't confirm existence to a reader who can't see
  // it. `world.entity.edit` is the bypass (Owner+GM+Worldbuilder) --
  // looser than Restricted Article Blocks' Owner/GM-only bypass, since
  // this gate is all-or-nothing (see world-article-visibility.ts's own
  // header for why that's safe).
  if (!mayReadWorldArticle(principal, worldId, entity.entity_type, rawBlocks)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Entity not found in this world'
    })
  }

  // Restricted Article Blocks pass. This route also seeds the Page
  // Builder's own edit draft (entities/[entityId]/index.vue) -- but a
  // non-Owner/GM editor (Worldbuilder included) never gets a Restricted
  // Block's real content or audience roster here, even though they could
  // edit this same article: only Owner/GM ever bypass the audience filter
  // (see article-restricted-blocks.ts's own header). The matching
  // write-side half of this guarantee lives in
  // entities/[entityId]/blocks/[blockKey].put.ts, which refuses to save
  // `article_override` for a non-Owner/GM principal whenever the
  // CURRENTLY STORED article already contains a Restricted Block -- so a
  // Worldbuilder's edit draft being filtered here can never silently
  // erase a secret they were never shown.
  const blocks = filterArticleOverrideBlocks(rawBlocks, principal, worldId)
  const statblock = Array.isArray(statblockRes?.data) ? (statblockRes.data[0] || null) : null
  const actions = Array.isArray(actionsRes?.data) ? actionsRes.data : []
  const monsterProfile = Array.isArray(monsterProfileRes?.data) ? (monsterProfileRes.data[0] || null) : null

  // Same mechanics computation entities.get.ts's list route already runs
  // on every row (legacy and catalogue alike) -- reused here so a
  // homebrew/legacy item/spell/species/class/feat opened through Search
  // shows the same Type/Rarity/Damage/Weight/Value/Source lines its own
  // collection-page selection already does, rather than only the
  // catalogue-sourced half of this pass's fix covering it.
  const collectionDisplayType = collectionSummaryDisplayType(entity, blocks)
  const collectionFacet = collectionSummaryFacet(entity, blocks)
  const collectionMetaLines = collectionSummaryMetaLines(entity, blocks)

  return {
    ...entity,
    blocks,
    statblock,
    actions,
    monsterProfile,
    displayType: collectionDisplayType,
    collectionFacet,
    collectionMetaLines,
    imageUrl: extractImageUrl(entity, blocks) || raceFluffImageUrl(entity) || spellFluffImageUrl(entity),
    raceFluffMarkdown: raceFluffMarkdown(entity)
  }
})
