// World-Wide Search -- catalogue result detail resolution.
//
// Every row/Directus-backed search result (entities, maps, eras, events)
// already has a real, existing, already-visibility-checked detail route
// (GET /entities/:entityId, GET /timelines/:timelineId) that the client
// calls directly -- no new server code needed for those (see
// world-wide-search-trace-and-plan.md §5.6). Catalogue-sourced results
// (species/class/item/spell/feat/enemy) are the ONE case with no such
// route at all: a `catalogue:<packageId>:<slug>` id is not a Directus row
// id, so `/entities/:entityId` cannot resolve it (confirmed: it `Number()`s
// the param). This route is that missing piece, and ONLY that piece --
// it resolves exactly one already-identified catalogue entry (never a
// slug/title lookup, never the whole catalogue returned to the client).
//
// Reuses the SAME resolution `getCatalogueBackedEntityRows`/
// `getCatalogueBackedEnemyRows` already perform for their list routes
// (entities.get.ts/enemies.get.ts) -- scoped to the ONE requested
// entityType, never "every type," and the same per-row
// text/image-resolution helpers those routes already call
// (buildCollectionTextFields, resolveLegacyOrFluffImageUrl). No new
// content-reading logic exists in this file.
import { requireCapability } from '../../../../utils/authorization'
import { getCatalogueBackedEntityRows, getCatalogueBackedEnemyRows } from '../../../../utils/catalogue-entity-bridge'
import { buildCollectionTextFields, resolveLegacyOrFluffImageUrl } from '../entities.get'
import { resolveDerivedImageUrl } from '../../../../../app/lib/content-presentation/effective-image'
import { collectionSummaryDisplayType, collectionSummaryFacet, collectionSummaryMetaLines } from '../../../../utils/entity-collection-summary'

const CATALOGUE_ENTITY_TYPES = new Set(['species', 'class', 'item', 'spell', 'feat'])

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  // World Read Authorization -- recheck, independent of the search
  // response that led here (world-wide-search-trace-and-plan.md §5.6,
  // item B: "A search result is data the client already asked for and
  // received; it is never treated as proof of authorization for the
  // follow-up load"). A membership revoked mid-session hits the SAME
  // 401/403 here a direct navigation would.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const query = getQuery(event) as Record<string, any>
  const entityType = String(query.entityType || '').trim().toLowerCase()
  const packageId = String(query.packageId || '').trim()
  const slug = String(query.slug || '').trim()

  if (!entityType || !packageId || !slug) {
    throw createError({ statusCode: 400, statusMessage: 'Missing entityType, packageId, or slug' })
  }

  if (entityType === 'enemy') {
    const rows = await getCatalogueBackedEnemyRows(worldId)
    const row = rows.find((candidate) => candidate.packageId === packageId && candidate.slug === slug)

    if (!row) {
      throw createError({ statusCode: 404, statusMessage: 'Catalogue entry not found in this world' })
    }

    return {
      id: row.id,
      title: row.title,
      entityType: 'enemy',
      displayType: 'Enemy',
      summary: row.summary,
      imageUrl: row.imageUrl,
      resolved: true
    }
  }

  // Catalogue entries carry no `visibility`/ownership concept at all
  // (record-visibility.ts's own header) -- `world.read`, already checked
  // above, is their complete gate. "Not found" covers both "no such entry"
  // and "this World has no binding that would resolve it," never a
  // separate 403 that would confirm existence.
  if (!CATALOGUE_ENTITY_TYPES.has(entityType)) {
    throw createError({ statusCode: 404, statusMessage: 'Catalogue entry not found in this world' })
  }

  const rows = await getCatalogueBackedEntityRows(worldId, [entityType])
  const row = rows.find((candidate) => candidate.packageId === packageId && candidate.slug === slug && candidate.entity_type === entityType)

  if (!row) {
    throw createError({ statusCode: 404, statusMessage: 'Catalogue entry not found in this world' })
  }

  const { summary, articleText, overviewText, coreText } = buildCollectionTextFields(row, row.blocks)
  const imageUrl = resolveDerivedImageUrl(row.effectiveImageOverride, () => resolveLegacyOrFluffImageUrl(row, row.blocks))

  // Same mechanics computation the Items/Species/Class collection pages
  // already use for this exact row shape (entities.get.ts's own list
  // route calls these three functions on every catalogue row) -- reused
  // verbatim, not reimplemented, so a search-selected Longsword and a
  // collection-page-selected Longsword show identical Type/Rarity/Damage/
  // Weight/Value/Source lines. `row.blocks` already reflects this World's
  // customized/effective values where the row has been customized --
  // getCatalogueBackedEntityRows resolves that before this route ever
  // sees the row, same as it does for entities.get.ts.
  const displayType = collectionSummaryDisplayType(row, row.blocks)
  const collectionFacet = collectionSummaryFacet(row, row.blocks)
  const collectionMetaLines = collectionSummaryMetaLines(row, row.blocks)

  return {
    id: row.id,
    title: row.title,
    entityType: row.entity_type,
    displayType,
    collectionFacet,
    collectionMetaLines,
    // Rich, multi-section content (the whole point of this pass's own
    // sibling task) takes priority over the short teaser -- a selected
    // search result opening the rail is exactly the "useful gameplay
    // reference" surface, not a compact card.
    summary: articleText || summary || overviewText || coreText,
    imageUrl,
    customized: Boolean(row.customized),
    resolved: true
  }
})
