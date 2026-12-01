import { requireCapability } from '../../../../utils/authorization'
import { directusServiceRequest } from '../../../../utils/directus'
import { mayReadRecord } from '../../../../utils/record-visibility'

// See entities.get.ts's own identical comment -- narrow structural types
// here, confirmed not to reproduce the Nuxt typed-route inference hazard.
interface EntityVisibilityRow {
  visibility: unknown
  owner_account_id?: string | null
}
interface EraVisibilityRow {
  visibility: unknown
}
interface EventVisibilityRow {
  visibility: unknown
}

function cleanText(value: any) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function shortText(value: any, limit = 180) {
  const text = cleanText(value)
  if (!text) return ''
  return text.length > limit ? `${text.slice(0, limit).trim()}...` : text
}

function titleCase(value: any) {
  return cleanText(value)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

function worldSlugPrefix(worldId: number) {
  return `w${worldId}-`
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
      sortOrder: Number(parsed?.sortOrder || 0) || 0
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

  const entitiesRes = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: {
      filter: { world_id: { _eq: worldId } },
      sort: 'title',
      limit: -1,
      fields: 'id,title,slug,entity_type,summary,visibility,owner_account_id'
    }
  })

  const erasRes = await directusServiceRequest('/items/eras', {
    method: 'GET',
    query: {
      filter: {
        slug: { _starts_with: prefix }
      },
      sort: 'sort,name',
      limit: -1,
      fields: 'id,name,slug,description,start_year,end_year,sort,visibility'
    }
  }).catch(() => ({ data: [] }))

  // READ-VISIBILITY POLICY pass -- entities, eras, AND events (independent
  // of their parent era, same reasoning as timelines/[timelineId].get.ts)
  // are each filtered through the SAME shared policy before contributing
  // any title/summary/count to `mentions`. Eras are filtered BEFORE being
  // used to drive the events query, so an unreadable era's events are
  // never even fetched -- "prevent related records from exposing an
  // unreadable parent."
  const allEntities = Array.isArray(entitiesRes?.data) ? entitiesRes.data : []
  const entities = allEntities.filter((row: EntityVisibilityRow) => mayReadRecord(principal, {
    worldId,
    visibility: row.visibility,
    ownerAccountId: row.owner_account_id
  }))

  const allEras = Array.isArray(erasRes?.data) ? erasRes.data : []
  const eras = allEras.filter((row: EraVisibilityRow) => mayReadRecord(principal, { worldId, visibility: row.visibility }))
  const eraById = new Map<string, any>()

  for (const era of eras) {
    eraById.set(String(era.id), era)
  }

  const eventsRes = eras.length
    ? await directusServiceRequest('/items/events', {
      method: 'GET',
      query: {
        filter: {
          era: { _in: eras.map((era: any) => era.id) }
        },
        sort: 'start_date,title',
        limit: -1,
        fields: 'id,title,slug,era,start_date,end_date,summary,body,visibility,status'
      }
    }).catch(() => ({ data: [] }))
    : { data: [] }

  const allEvents = Array.isArray(eventsRes?.data) ? eventsRes.data : []
  const events = allEvents.filter((row: EventVisibilityRow) => mayReadRecord(principal, { worldId, visibility: row.visibility }))

  const entitySuggestions = entities
    .map((entity: any) => ({
      id: `entity:${entity.id}`,
      targetId: String(entity.id || ''),
      title: cleanText(entity.title || ''),
      slug: cleanText(entity.slug || ''),
      entity_type: cleanText(entity.entity_type || 'entity'),
      entityType: titleCase(entity.entity_type || 'entity'),
      summary: shortText(entity.summary || ''),
      mentionType: 'entity'
    }))
    .filter((entity: any) => entity.targetId && entity.title)

  const timelineSuggestions = eras
    .map((era: any) => ({
      id: `timeline:${era.id}`,
      targetId: String(era.id || ''),
      title: cleanText(era.name || ''),
      slug: cleanText(era.slug || ''),
      entity_type: 'timeline',
      entityType: 'Timeline',
      summary: shortText(era.description || ''),
      mentionType: 'timeline'
    }))
    .filter((timeline: any) => timeline.targetId && timeline.title)

  const eventSuggestions = events
    .map((item: any) => {
      const era = eraById.get(String(item.era)) || null
      const timelineTitle = cleanText(era?.name || 'Timeline')
      const meta = parseEventMeta(item.body)
      const date = cleanText(
        meta.dateLabel && meta.endDateLabel
          ? `${meta.dateLabel} - ${meta.endDateLabel}`
          : meta.dateLabel || meta.endDateLabel || item.start_date || item.end_date || ''
      )
      const body = stripEventMeta(item.body)
      const kind = titleCase(meta.eventKind || 'event')

      return {
        id: `timeline_event:${item.id}`,
        targetId: String(item.id || ''),
        timelineId: String(item.era || ''),
        title: cleanText(item.title || ''),
        slug: cleanText(item.slug || ''),
        entity_type: 'timeline_event',
        entityType: kind || 'Timeline Event',
        summary: shortText([timelineTitle, date, item.summary || body].filter(Boolean).join(' / ')),
        mentionType: 'timeline_event'
      }
    })
    .filter((item: any) => item.targetId && item.title)

  return {
    mentions: [
      ...entitySuggestions,
      ...timelineSuggestions,
      ...eventSuggestions
    ].sort((a: any, b: any) => a.title.localeCompare(b.title))
  }
})
