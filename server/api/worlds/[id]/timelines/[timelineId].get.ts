import { requireCapability } from '../../../../utils/authorization'
import { directusServiceRequest } from '../../../../utils/directus'
import { mayReadRecord } from '../../../../utils/record-visibility'

// See entities.get.ts's own identical comment -- a narrow structural type
// here, confirmed not to reproduce the Nuxt typed-route inference hazard.
interface EventVisibilityRow {
  visibility: unknown
}

function cleanText(value: any) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function cleanSlugPart(value: any) {
  return String(value ?? '').trim()
}

function worldSlugPrefix(worldId: number) {
  return `w${worldId}-`
}

function normalizeTimeline(row: any, worldId: number) {
  return {
    id: String(row?.id || ''),
    worldId,
    title: cleanText(row?.name || 'Untitled Timeline'),
    slug: cleanSlugPart(row?.slug || ''),
    description: String(row?.description || '').trim(),
    visibility: cleanText(row?.visibility || 'public'),
    sortOrder: Number(row?.sort || 0),
    startYear: row?.start_year ?? null,
    endYear: row?.end_year ?? null
  }
}

function parseEventMeta(body: any) {
  const raw = String(body || '')
  const match = raw.match(/<!--eldra:event-meta\s+({[\s\S]*?})\s*-->/)

  if (!match?.[1]) {
    return {
      eventKind: 'event',
      dateLabel: '',
      endDateLabel: '',
      sortOrder: 0
    }
  }

  try {
    const parsed = JSON.parse(match[1])
    return {
      eventKind: cleanText(parsed?.eventKind || 'event') || 'event',
      dateLabel: cleanText(parsed?.dateLabel || ''),
      endDateLabel: cleanText(parsed?.endDateLabel || ''),
      sortOrder: Number(parsed?.sortOrder || 0) || 0,
      parentEventId: cleanText(parsed?.parentEventId || ''),
      imageFileId: cleanText(parsed?.imageFileId || ''),
      imageUrl: cleanText(parsed?.imageUrl || '')
    }
  } catch {
    return {
      eventKind: 'event',
      dateLabel: '',
      endDateLabel: '',
      sortOrder: 0
    }
  }
}

function stripEventMeta(body: any) {
  return String(body || '').replace(/<!--eldra:event-meta\s+{[\s\S]*?}\s*-->\s*/g, '').trim()
}

function normalizeEvent(row: any, timeline: any) {
  const slug = cleanSlugPart(row?.slug || '')
  const meta = parseEventMeta(row?.body)
  const body = stripEventMeta(row?.body)
  const fallbackStart = cleanText(row?.start_date || '')
  const fallbackEnd = cleanText(row?.end_date || '')

  return {
    id: String(row?.id || ''),
    worldId: timeline.worldId,
    timelineId: String(timeline.id || ''),
    title: cleanText(row?.title || 'Untitled Event'),
    slug,
    eventKind: meta.eventKind || 'event',
    dateLabel: meta.dateLabel || fallbackStart,
    endDateLabel: meta.endDateLabel || fallbackEnd,
    sortOrder: meta.sortOrder || 0,
    parentEventId: meta.parentEventId || '',
    imageFileId: meta.imageFileId || '',
    imageUrl: meta.imageUrl || (meta.imageFileId ? `/api/assets/${meta.imageFileId}` : ''),
    summaryMarkdown: body || String(row?.summary || '').trim(),
    summary: String(row?.summary || '').trim(),
    visibility: cleanText(row?.visibility || 'public'),
    status: cleanText(row?.status || 'draft'),
    url: `/worlds/${timeline.worldId}/timelines/${cleanSlugPart(timeline.slug || timeline.id)}#${slug || row?.id}`,
    createdAt: row?.date_created || null,
    updatedAt: row?.date_updated || null
  }
}

async function findTimeline(worldId: number, timelineKey: string) {
  const prefix = worldSlugPrefix(worldId)

  const byIdRes = await directusServiceRequest('/items/eras', {
    method: 'GET',
    query: {
      filter: {
        id: { _eq: timelineKey }
      },
      limit: 1,
      fields: 'id,name,slug,description,start_year,end_year,sort,visibility'
    }
  }).catch(() => ({ data: [] }))

  const byId = Array.isArray(byIdRes?.data) ? byIdRes.data[0] : null

  if (byId && String(byId.slug || '').startsWith(prefix)) {
    return byId
  }

  const bySlugRes = await directusServiceRequest('/items/eras', {
    method: 'GET',
    query: {
      filter: {
        slug: { _eq: timelineKey }
      },
      limit: 1,
      fields: 'id,name,slug,description,start_year,end_year,sort,visibility'
    }
  }).catch(() => ({ data: [] }))

  const bySlug = Array.isArray(bySlugRes?.data) ? bySlugRes.data[0] : null

  if (bySlug && String(bySlug.slug || '').startsWith(prefix)) {
    return bySlug
  }

  return null
}

export default defineEventHandler(async (event) => {
  const worldId = Number(getRouterParam(event, 'id') || 0)
  const timelineKey = cleanText(getRouterParam(event, 'timelineId'))

  if (!worldId || !timelineKey) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or timeline id' })
  }

  // World Read Authorization pass -- see entities.get.ts's own comment at
  // the identical check for the full rationale. `findTimeline` below
  // already correctly verifies the resolved row's own slug prefix matches
  // THIS worldId (a World B timeline id/slug never resolves here); this
  // adds the separate, previously-missing check of WHO may ask at all.
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId: String(worldId) })

  const timelineRow = await findTimeline(worldId, timelineKey)

  if (!timelineRow) {
    throw createError({ statusCode: 404, statusMessage: 'Timeline not found' })
  }

  // READ-VISIBILITY POLICY pass -- "a protected list does not secure an
  // unprotected detail route," and "prevent related records from
  // exposing an unreadable parent": a private, Owner/GM-only timeline
  // (eras have no ownership concept -- see timelines/index.get.ts's own
  // comment on the 'public'-vs-'world' legacy-default equivalence) must
  // deny the WHOLE request, not just quietly omit it from a list. Same
  // 404 the world-mismatch case already uses, deliberately -- a 403 here
  // would confirm "this timeline id exists, you just can't see it,"
  // which the existing wrong-World case already avoids leaking.
  if (!mayReadRecord(principal, { worldId, visibility: timelineRow.visibility })) {
    throw createError({ statusCode: 404, statusMessage: 'Timeline not found' })
  }

  const timeline = normalizeTimeline(timelineRow, worldId)

  const eventsRes = await directusServiceRequest('/items/events', {
    method: 'GET',
    query: {
      filter: {
        era: { _eq: timeline.id }
      },
      sort: 'start_date,title',
      limit: -1,
      fields: 'id,title,slug,era,start_date,end_date,summary,body,visibility,status'
    }
  })

  // Each event carries its OWN `visibility`, independent of its parent
  // era's -- a private event inside an otherwise-readable timeline is
  // filtered out individually, the same no-ownership-concept Owner/GM
  // -only rule the era itself just used.
  const allEventRows = Array.isArray(eventsRes?.data) ? eventsRes.data : []
  const readableEventRows = allEventRows.filter((row: EventVisibilityRow) => mayReadRecord(principal, {
    worldId,
    visibility: row.visibility
  }))

  const events = readableEventRows
    .map((row: any) => normalizeEvent(row, timeline))
    .sort((a: any, b: any) => {
        const sortDiff = Number(a.sortOrder || 0) - Number(b.sortOrder || 0)
        if (sortDiff) return sortDiff

        const dateDiff = String(a.dateLabel || '').localeCompare(String(b.dateLabel || ''))
        if (dateDiff) return dateDiff

        return String(a.title || '').localeCompare(String(b.title || ''))
      })

  return {
    worldId,
    timeline,
    events
  }
})
