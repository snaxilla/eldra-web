import fs from 'node:fs'
import path from 'node:path'
import { requireCapability } from '../../../utils/authorization'
import { directusServiceRequest } from '../../../utils/directus'
import { mayReadRecord } from '../../../utils/record-visibility'
import { getCatalogueBackedEntityRows } from '../../../utils/catalogue-entity-bridge'
import { resolveDerivedImageUrl } from '../../../../app/lib/content-presentation/effective-image'
import { collectionSummaryDisplayType, collectionSummaryFacet, collectionSummaryMetaLines } from '../../../utils/entity-collection-summary'
import { buildClassArticleMarkdownFromBlocks, buildSpeciesArticleMarkdownFromBlocks } from '../../../../app/lib/world-entity-collection/catalogue-article-markdown'
import { filterArticleOverrideBlocks } from '../../../utils/article-restricted-blocks'
import { mayReadWorldArticle } from '../../../utils/world-article-visibility'

// Narrow structural type for the inline visibility filter below -- confirmed
// (by direct typecheck experiment, see record-visibility.ts's own header)
// that a non-`any` row type at a `mayReadRecord` filter call site does NOT
// reproduce the Nuxt typed-route inference hazard; only importing a
// GENERIC helper function did. `world_id` is read directly from each row
// here (unlike enemies.get.ts's World-prefiltered query), so it is part of
// this type too.
interface LegacyEntityVisibilityRow {
  world_id: string | number
  visibility: unknown
  owner_account_id?: string | null
}

const CLASS_DATA_DIR = '/opt/eldra/datasets/5etools-src/data/class'
const RACE_FLUFF_FILE = '/opt/eldra/datasets/5etools-src/data/fluff-races.json'
const SPELL_FLUFF_DIR = '/opt/eldra/datasets/5etools-src/data/spells'

const SUMMARY_BLOCK_KEYS = [
  'overview',
  'item_core',
  'spell_core',
  'location_core',
  'character_core',
  'species_core',
  'race_core',
  'class_core',
  'background_core',
  'feat_core',
  'article_override'
]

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

function classNameFromSlug(slug: string, title: string) {
  const source = sourceFromSlug(slug).toLowerCase()
  let raw = String(slug || '').toLowerCase()
  if (source && raw.endsWith(`-${source}`)) raw = raw.slice(0, -(source.length + 1))
  return raw || String(title || '').toLowerCase()
}

function classFluffImageUrl(row: any) {
  if (String(row?.entity_type || '').toLowerCase() !== 'class') return null

  const slugName = classNameFromSlug(row?.slug, row?.title)
  const source = sourceFromSlug(row?.slug)
  const filePath = path.join(CLASS_DATA_DIR, `fluff-class-${slugName}.json`)
  const fluff = readJsonSafe(filePath)
  const list = Array.isArray(fluff?.classFluff) ? fluff.classFluff : []

  const preferred =
    list.find((item: any) =>
      String(item?.name || '').toLowerCase() === String(row?.title || '').toLowerCase() &&
      String(item?.source || '').toUpperCase() === source
    ) ||
    list.find((item: any) =>
      String(item?.name || '').toLowerCase() === String(row?.title || '').toLowerCase() &&
      Array.isArray(item?.images) &&
      item.images.length
    )

  const image = Array.isArray(preferred?.images) ? preferred.images[0] : null
  const imagePath = image?.href?.path

  return imagePath ? `/api/5etools-img/${imagePath}` : null
}

function raceFluffImageUrl(row: any) {
  const type = String(row?.entity_type || '').toLowerCase()
  if (type !== 'species' && type !== 'race') return null

  const source = sourceFromSlug(row?.slug)
  const title = String(row?.title || '').trim().toLowerCase()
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

function spellFluffImageUrl(row: any) {
  if (String(row?.entity_type || '').toLowerCase() !== 'spell') return null

  const source = sourceFromSlug(row?.slug)
  if (!source) return null

  const filePath = path.join(SPELL_FLUFF_DIR, `fluff-spells-${source.toLowerCase()}.json`)
  const fluff = readJsonSafe(filePath)
  const list = Array.isArray(fluff?.spellFluff) ? fluff.spellFluff : []
  const title = String(row?.title || '').trim().toLowerCase()

  const found = list.find((item: any) =>
    String(item?.name || '').trim().toLowerCase() === title &&
    Array.isArray(item?.images) &&
    item.images.length
  )

  const imagePath = found?.images?.[0]?.href?.path
  return imagePath ? `/api/5etools-img/${imagePath}` : null
}


function entityImageUrl(row: any) {
  const image = row?.image

  if (!image) return null
  if (typeof image === 'string' && image.trim()) return `/api/assets/${image}`
  if (typeof image === 'number') return `/api/assets/${image}`

  if (typeof image === 'object') {
    if (image.image_url) return image.image_url
    if (image.file_id) return `/api/assets/${image.file_id}`
    if (image.id) return `/api/assets/${image.id}`
  }

  return null
}

// World-Wide Search pass -- the SAME image chain this route already
// applies inline (entityImageUrl -> extractImageUrl(blocks) ->
// classFluffImageUrl -> raceFluffImageUrl -> spellFluffImageUrl), factored
// out and exported so a second caller needing a search result's thumbnail
// (server/utils/world-search.ts) does not re-derive its own, separate
// image-resolution logic for the same rows. Behavior at this route's own
// call site (below) is unchanged -- this is an extraction, not a rewrite.
export function resolveLegacyOrFluffImageUrl(row: any, blocks: any[] = []) {
  return (
    entityImageUrl(row) ||
    extractImageUrl(blocks) ||
    classFluffImageUrl(row) ||
    raceFluffImageUrl(row) ||
    spellFluffImageUrl(row)
  )
}

function extractImageUrl(blocks: any[] = []) {
  for (const block of blocks) {
    const image = block?.data?.image
    if (!image) continue

    if (typeof image === 'string' && image.trim()) {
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

function cleanPreviewText(value: any, limit = 420) {
  const text = String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\{@(?:filter|spell|item|creature|class|race|variantrule|condition|skill|action|sense|damage|book|hazard|reward|feat)\s+([^|}]+)(?:\|[^}]*)?\}/g, '$1')
    .replace(/\{@(?:i|b|dice|damage|hit|dc|scaledice|scaledamage)\s+([^}]+)\}/g, '$1')
    .replace(/\{@[^}]+\}/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return text.length > limit ? `${text.slice(0, limit).trim()}...` : text
}

function blockKey(block: any) {
  return String(block?.block_key || block?.blockKey || '')
}

function extractOverviewText(blocks: any[] = []) {
  const overview = blocks.find((block: any) => blockKey(block) === 'overview')
  return cleanPreviewText(overview?.data?.text || '')
}

function extractCoreText(blocks: any[] = []) {
  for (const key of ['item_core', 'spell_core', 'location_core', 'character_core']) {
    const block = blocks.find((item: any) => blockKey(item) === key)
    const data = block?.data || {}

    const text =
      data.summary ||
      data.description ||
      data.text ||
      data.entry ||
      ''

    const clean = cleanPreviewText(text)
    if (clean) return clean
  }

  const articleOverride = blocks.find((item: any) => blockKey(item) === 'article_override')
  const articleText = cleanPreviewText(articleOverride?.data?.article || articleOverride?.data?.body || '')
  if (articleText) return articleText

  return ''
}

// Species/Class Context Content pass (owner follow-up) -- ROOT CAUSE: the
// rail's own "useful information" was limited to a handful of meta-line
// facts (Size/Speed/a trait COUNT; Hit Die/Saves/Primary Ability). The
// actual trait/feature NAMES and their own readable prose already existed
// -- buildSpeciesArticleMarkdownFromBlocks/buildClassArticleMarkdownFromBlocks
// (relocated from WorldEntityInteractivePage.vue, not rewritten) already
// built them correctly from this exact route's own per-row `blocks` -- but
// nothing ever put that text into the summary-mode response a
// catalogue-sourced entity actually receives (extractCoreText above never
// recognized species_core/class_core, and `.blocks` itself is never sent
// in summary mode at all). This is the one additional read that makes the
// already-correct content reachable; no new parsing, no new content.
//
// Deliberately NOT run through cleanPreviewText: that helper collapses all
// whitespace to single spaces (`\s+` -> ' '), which is correct for a
// one-line card teaser but would destroy this content's own `##` heading
// lines and paragraph breaks -- exactly the structure "readable sections"
// depends on. The 5etools {@tag ...} markup is already stripped during
// building (clean5eText, inside the shared builders), so there is nothing
// left here that cleanPreviewText's own stripping would still need to do;
// only a trim.
function extractCatalogueArticleText(entityType: string, blocks: any[] = []) {
  const type = String(entityType || '').trim().toLowerCase()

  if (type === 'species' || type === 'race') {
    return buildSpeciesArticleMarkdownFromBlocks(blocks).trim()
  }

  if (type === 'class') {
    return buildClassArticleMarkdownFromBlocks(blocks).trim()
  }

  return ''
}

// Species/Class Collection-Card Regression Repair. Exported (same reason
// enemies.get.ts exports withResolvedCatalogueEnemyImages) so the one
// property this bug was actually about -- `summary` (the compact card's
// teaser) and `articleDetail` (the rail-only rich content) never carry the
// SAME full-article text -- has a direct, non-Nuxt-harness unit test
// rather than only a reasoned trace. See the inline comment at this
// function's call sites for the full regression story.
export function buildCollectionTextFields(row: any, entityBlocks: any[] = []) {
  const overviewText = extractOverviewText(entityBlocks)
  const coreText = extractCoreText(entityBlocks)
  const articleText = extractCatalogueArticleText(row?.entity_type, entityBlocks)

  return {
    overviewText,
    coreText,
    articleText,
    summary: cleanPreviewText(row?.summary || overviewText || coreText || ''),
    fullSummary: String(row?.summary || '').trim() || overviewText || coreText
  }
}

function shouldUseSummaryMode(query: Record<string, any>) {
  const mode = String(query.mode || '').trim().toLowerCase()
  const summary = String(query.summary || '').trim().toLowerCase()
  const includeBlocks = String(query.includeBlocks || '').trim().toLowerCase()

  return (
    mode === 'summary' ||
    summary === '1' ||
    summary === 'true' ||
    includeBlocks === '0' ||
    includeBlocks === 'false'
  )
}


function normalizeTypeFilter(value: any) {
  const raw = Array.isArray(value) ? value.join(',') : String(value || '')

  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const query = getQuery(event) as Record<string, any>
  const summaryMode = shouldUseSummaryMode(query)

  if (!worldId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world id'
    })
  }

  // World Read Authorization pass -- this route previously called neither
  // `requireCapability` nor read `event.context.principal` at all, so any
  // authenticated Eldra account (not necessarily a member of THIS World)
  // could list another World's full entity roster. `world.read` is held by
  // every membership role (owner/gm/worldbuilder/player/observer), so this
  // is exactly "is this caller a member of this World," never a narrower
  // gate than any real role already passes. Checked BEFORE the Directus
  // query/catalogue resolution below, not after.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const typeFilter = normalizeTypeFilter(query.type || query.types || query.entityType || query.entityTypes)

  const entityFilter: Record<string, any> = {
    world_id: { _eq: worldId }
  }

  if (typeFilter.length) {
    entityFilter.entity_type = { _in: typeFilter }
  }

  const entitiesRes = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: entityFilter,
      sort: 'title',
      limit: -1,
      fields: [
        'id',
        'title',
        'slug',
        'world_id',
        'system_key',
        'entity_type',
        'status',
        'visibility',
        'owner_account_id',
        'summary',
        'created_at',
        'updated_at',
        'image'
      ].join(',')
    }
  })

  // READ-VISIBILITY POLICY pass -- filtered BEFORE computing `entityIds`,
  // so a denied row's blocks are never fetched at all (the expensive part
  // of this route, not the cheap entity list read) and a denied row can
  // never contribute a title/summary/count to the response. Catalogue
  // -backed rows (species/class/item/spell/feat, appended below) have no
  // visibility/ownership concept at all -- see record-visibility.ts's own
  // header and this pass's architecture-doc update for why that is a
  // traced design, not an oversight, and are never passed through this
  // filter.
  const allLegacyRows = Array.isArray(entitiesRes?.data) ? entitiesRes.data : []
  const legacyRows = allLegacyRows.filter((row: LegacyEntityVisibilityRow) => mayReadRecord(principal, {
    worldId: row.world_id,
    visibility: row.visibility,
    ownerAccountId: row.owner_account_id
  }))
  const entityIds = legacyRows.map((row: any) => row.id).filter(Boolean)

  let blocks: any[] = []
  if (entityIds.length) {
    const filter: any = {
      entity_id: { _in: entityIds }
    }

    if (summaryMode) {
      filter.block_key = { _in: SUMMARY_BLOCK_KEYS }
    }

    const blocksRes = await directusServiceRequest('/items/block_instances', {
      method: 'GET',
      query: {
        filter,
        sort: 'entity_id,sort',
        limit: -1,
        fields: summaryMode ? 'entity_id,block_key,data' : '*'
      }
    })

    blocks = Array.isArray(blocksRes?.data) ? blocksRes.data : []
  }

  // Catalogue-backed pseudo rows -- the Content Pack Browsers Regression
  // Repair. Content of these entity types now resolves through the World's
  // bound/published Content Packs rather than (only) `entities`, since the
  // content migration moved 5etools imports off this legacy path -- see
  // catalogue-entity-bridge.ts's own header for the full root-cause trace.
  // Additive only: homebrew-authored entities of the same types (still
  // written into `entities`/`block_instances` by the Homebrew Forge) are
  // untouched above and simply appear alongside these. A type this endpoint
  // is asked for that has no catalogue-backed category (location, character,
  // npc, ...) costs nothing extra -- getCatalogueBackedEntityRows filters to
  // known categories itself.
  const catalogueRows = await getCatalogueBackedEntityRows(worldId, typeFilter)

  const blocksByEntityId = new Map<string, any[]>()

  for (const block of blocks) {
    const entityId = String(block.entity_id)
    if (!blocksByEntityId.has(entityId)) {
      blocksByEntityId.set(entityId, [])
    }
    blocksByEntityId.get(entityId)!.push(block)
  }

  for (const catalogueRow of catalogueRows) {
    blocksByEntityId.set(catalogueRow.id, catalogueRow.blocks)
  }

  // GM-only articles by default pass. A row the reader cannot even see is
  // EXCLUDED from the list entirely (not merely block-filtered) -- this is
  // what keeps a GM-only Location out of the Locations page. Checked
  // against the full `article_override` block (never block-filtered by
  // filterArticleOverrideBlocks below, which only strips Restricted Block
  // metadata -- the whole-article `data.audience` field it never touches
  // is still intact there) and BEFORE Restricted Block filtering runs, so
  // a Restricted Block grant alone can never surface an otherwise-
  // unreadable article. Catalogue rows are untouched: they have no
  // backing `entities` row/entity_type gate under this policy (see
  // world-article-audience.ts's denylist) and are never passed through
  // this filter.
  const visibleLegacyRows = legacyRows.filter((row: { id: string | number; entity_type: unknown }) =>
    mayReadWorldArticle(principal, worldId, row.entity_type, blocksByEntityId.get(String(row.id)) || [])
  )

  const rows = [
    ...visibleLegacyRows.map((row: Record<string, unknown>) => ({ ...row, __source: 'legacy' as const })),
    ...catalogueRows.map(({ blocks: _blocks, ...row }) => row)
  ]

  return rows.map((row: any) => {
    // Restricted Article Blocks pass. No caller of this route's full
    // (non-summary) mode resaves `article_override` content (confirmed by
    // tracing every current caller: edit.vue and builder.vue both only
    // ever request summary mode for this route) -- so, unlike entities/
    // [entityId].get.ts, there is no resave-safety reason to show a
    // Worldbuilder who is not also Owner/GM and not in a block's own
    // audience anything other than the same filtered view a Player gets.
    const entityBlocks = filterArticleOverrideBlocks(blocksByEntityId.get(String(row.id)) || [], principal, worldId)
    const derivedImageUrl = resolveDerivedImageUrl(
      row.effectiveImageOverride,
      () => resolveLegacyOrFluffImageUrl(row, entityBlocks)
    )

    // Species/Class Collection-Card Regression Repair -- `summary` (the
    // compact card's teaser, read by WorldEntityInteractivePage.vue's
    // `summaryForEntity`/`data-collection-card-summary`) used to be OR'd
    // with the full species/class article text below. A catalogue
    // species/class row has no short `row.summary`/overview/core text, so
    // every card for those two types silently rendered the ENTIRE
    // multi-section article -- full Class Features/Starting Equipment
    // lists, stretched artwork, exploded card height. The rail and the
    // card must never share one field once either can hold full-article
    // content: `articleDetail` below carries it for the rail ONLY (see
    // `selectedSummary` in WorldEntityInteractivePage.vue); `summary`
    // stays a short teaser (or empty, which the card already renders as
    // "Details available in the context rail" -- the established
    // pre-regression fallback, not a new one). See
    // buildCollectionTextFields's own comment and its test coverage.
    const { articleText, summary, fullSummary } = buildCollectionTextFields(row, entityBlocks)
    const collectionDisplayType = collectionSummaryDisplayType(row, entityBlocks)
    const collectionFacet = collectionSummaryFacet(row, entityBlocks)
    const collectionMetaLines = collectionSummaryMetaLines(row, entityBlocks)

    if (summaryMode) {
      return {
        id: row.id,
        title: row.title,
        slug: row.slug,
        world_id: row.world_id,
        system_key: row.system_key,
        entity_type: row.entity_type,
        entityType: row.entity_type,
        status: row.status,
        visibility: row.visibility,
        owner_account_id: row.owner_account_id ?? null,
        ownerAccountId: row.owner_account_id ?? null,
        summary,
        // Rail-only rich content -- never read by the compact card or its
        // search haystack's short-teaser path (see the comment above
        // `articleText`). Empty string for every type except species/class
        // today.
        articleDetail: articleText,
        article_detail: articleText,
        created_at: row.created_at,
        updated_at: row.updated_at,
        image: row.image,
        displayType: collectionDisplayType,
        display_type: collectionDisplayType,
        collectionFacet,
        collection_facet: collectionFacet,
        collectionMetaLines,
        collection_meta_lines: collectionMetaLines,
        metaLines: collectionMetaLines,
        imageUrl: derivedImageUrl,
        image_url: derivedImageUrl,
        __source: row.__source || 'legacy',
        // Direct-edit consolidation pass -- lets the context rail show
        // "Customized for this World" instead of a blanket "From a
        // published Content Pack" for every catalogue-sourced row.
        // `undefined` for a legacy/homebrew row (never catalogue-sourced,
        // so the question does not apply); `false` for a catalogue row
        // that is still the pristine pinned/channel entry.
        customized: row.__source === 'catalogue' ? Boolean(row.customized) : undefined,
        packageId: row.__source === 'catalogue' ? row.packageId : undefined,
        contentEntityId: row.__source === 'catalogue' ? row.contentEntityId : undefined
      }
    }

    return {
      ...row,
      blocks: entityBlocks,
      displayType: collectionDisplayType,
      display_type: collectionDisplayType,
      collectionFacet,
      collection_facet: collectionFacet,
      collectionMetaLines,
      collection_meta_lines: collectionMetaLines,
      metaLines: collectionMetaLines,
      imageUrl: derivedImageUrl,
      image_url: derivedImageUrl,
      summary: fullSummary,
      articleDetail: articleText,
      article_detail: articleText
    }
  })
})
