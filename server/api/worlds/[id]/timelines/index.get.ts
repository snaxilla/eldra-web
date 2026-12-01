import { requireCapability } from '../../../../utils/authorization'
import { directusServiceRequest } from '../../../../utils/directus'
import { mayReadRecord } from '../../../../utils/record-visibility'

// See entities.get.ts's own identical comment -- a narrow structural type
// here, confirmed not to reproduce the Nuxt typed-route inference hazard.
interface EraVisibilityRow {
  visibility: unknown
}

function cleanText(value: any) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function worldSlugPrefix(worldId: number) {
  return `w${worldId}-`
}

function normalizeTimeline(row: any, worldId: number) {
  return {
    id: String(row?.id || ''),
    worldId,
    title: cleanText(row?.name || 'Untitled Timeline'),
    slug: cleanText(row?.slug || ''),
    description: String(row?.description || '').trim(),
    visibility: cleanText(row?.visibility || 'public'),
    sortOrder: Number(row?.sort || 0),
    startYear: row?.start_year ?? null,
    endYear: row?.end_year ?? null,
    createdAt: row?.date_created || null,
    updatedAt: row?.date_updated || null
  }
}

export default defineEventHandler(async (event) => {
  const worldId = Number(getRouterParam(event, 'id') || 0)

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  // World Read Authorization pass -- see entities.get.ts's own comment at
  // the identical check for the full rationale.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId: String(worldId) })

  const prefix = worldSlugPrefix(worldId)

  const res = await directusServiceRequest('/items/eras', {
    method: 'GET',
    query: {
      filter: {
        slug: { _starts_with: prefix }
      },
      sort: 'sort,name',
      limit: -1,
      fields: 'id,name,slug,description,start_year,end_year,sort,visibility'
    }
  })

  // READ-VISIBILITY POLICY pass. Timelines (`eras`) have no ownership
  // concept at all (always GM-authored, never player-owned) -- a private
  // era is Owner/GM-only, with no owner branch to fall back to, exactly
  // §8.4's "private + unowned" case. `eras.visibility` defaults to
  // `'public'` at every write site (index.post.ts, [timelineId].patch.ts,
  // events.post.ts), NOT `'world'` like entities -- a genuinely different
  // documented legacy default, preserved here rather than overwritten:
  // `normalizeRecordVisibility` collapsing an unexpected value to `'world'`
  // internally produces the IDENTICAL access decision `'public'` would
  // (this pass treats the two identically, record-visibility.ts's own
  // header), so this does not relabel what eras actually default to, it
  // only decides readability from it.
  const allRows = Array.isArray(res?.data) ? res.data : []
  const readableRows = allRows.filter((row: EraVisibilityRow) => mayReadRecord(principal, {
    worldId,
    visibility: row.visibility
  }))
  const timelines = readableRows.map((row: any) => normalizeTimeline(row, worldId))

  return {
    worldId,
    timelines
  }
})
