// World-Wide Search -- shell-to-page context wiring (world-wide-search-trace-and-plan.md
// §5.6). The search control (mounted in the workspace shell, reachable
// from every World page) writes a selection here; each host page that
// already embeds WorldEntityContextDrawer watches it and resolves/opens
// it through that SAME type's own existing detail route -- no new
// resolution code per page, and no new trust boundary (item B below).
import type { WorldSearchResult, WorldSearchResultRef } from '~/lib/eldra/world-search'

export type PendingWorldSearchSelection = {
  result: WorldSearchResult
  requestToken: number
}

// Ownership: the SEARCH component writes this; it never resolves or
// opens anything itself. `null` = nothing pending. Cross-component,
// SSR-safe `useState`, matching this workspace's own established
// convention (`world-show-background-active` is the most recent
// precedent cited by the plan).
export function usePendingWorldSearchSelection() {
  return useState<PendingWorldSearchSelection | null>('world-search-pending-selection', () => null)
}

// Incremented on every NEW selection, including a bare close/clear --
// compared at the moment an async resolution completes so a stale
// response (the user picked something else, or closed search, before a
// slow fetch returned) is discarded rather than clobbering whatever is
// now showing. Same idiom WorldMediaPicker.vue's own
// retryTokens/sidePreviewLoadedId guards already use elsewhere in this
// codebase (§4.3), applied to this async step instead of an image load.
export function useWorldSearchSelectionToken() {
  return useState<number>('world-search-selection-token', () => 0)
}

export type ResolvedWorldSearchEntity = {
  id: string
  title: string
  entityType: string
  displayType?: string
  // See WorldEntityContextDrawer.vue's own `detailLines` computed --
  // ready-made mechanics lines (Type/Rarity/Damage/Weight/Value/Source,
  // spell Level/School/..., etc.), reusing the SAME
  // collectionSummaryMetaLines() the Items/Species/Class collection pages
  // already compute for this exact row. Rendered verbatim by the drawer
  // with zero changes there -- that computed already reads this field
  // first, before synthesizing a generic "Type: X" fallback.
  detailLines?: string[]
  summary: string
  imageUrl: string | null
  url: string
  destinationMapUrl?: string
  destinationMapTitle?: string
  resolved: true
  // See WorldEntityContextDrawer.vue's own `hideReadMore` prop comment --
  // true whenever this selection has no real full-view destination
  // (`url` is empty), so the host does not pass a dead "Read More"
  // button through to the drawer.
  hideReadMore: boolean
}

// Pure decision, extracted for direct unit testing without a fetch mock
// (same reasoning app/lib/eldra/world-show-background.ts's own
// shouldRestoreOnEscape gives): is a resolution whose async work just
// completed still the one the user wants applied, or did a later
// selection (or a clear) supersede it first?
export function isSearchSelectionStillCurrent(resolvedToken: number, currentToken: number): boolean {
  return resolvedToken === currentToken
}

function timelineEventUrl(worldId: string, era: { slug?: string; id?: string }, eventSlug: string, eventId: string): string {
  const timelineKey = era.slug || era.id || ''
  return `/worlds/${worldId}/timelines/${timelineKey}#${eventSlug || eventId}`
}

// The ONE place a WorldSearchResultRef is turned into a drawer-ready
// entity. Each branch reuses an EXISTING, already-authorized detail
// route (or, for Maps, the search result's own already-returned data --
// there is no separate Map detail route, §2.5) -- never a second,
// search-specific resolution path. Returns `null` on any failure
// (401/403/404/network) rather than throwing, so a caller can simply drop
// the selection instead of crashing the host page -- a result whose
// permissions changed between the search response and this click hits
// the SAME authorization a direct navigation would (item B, §5.6): this
// function adds no new trust boundary of its own.
export async function resolveWorldSearchSelection(worldId: string, result: WorldSearchResult): Promise<ResolvedWorldSearchEntity | null> {
  const ref: WorldSearchResultRef = result.ref

  try {
    if (ref.kind === 'catalogue') {
      const detail: any = await $fetch(`/api/worlds/${worldId}/search/detail`, {
        query: { entityType: ref.entityType, packageId: ref.packageId, slug: ref.slug }
      })

      return {
        id: String(detail?.id || ''),
        title: String(detail?.title || result.title),
        entityType: String(detail?.entityType || result.type),
        displayType: detail?.displayType,
        detailLines: Array.isArray(detail?.collectionMetaLines) ? detail.collectionMetaLines : undefined,
        summary: String(detail?.summary || ''),
        imageUrl: detail?.imageUrl || result.thumbnailUrl || null,
        // Catalogue content has no backing `entities.id` -- no article
        // route can exist for it (§2.5). Never invented here.
        url: '',
        resolved: true,
        hideReadMore: true
      }
    }

    if (ref.collection === 'maps') {
      // No standalone Map detail route exists (§2.5) -- the search
      // result's own already-returned fields ARE the full content this
      // type has; the rail's only real action is "Open Map" below, not a
      // Read-More destination that does not exist.
      return {
        id: ref.id,
        title: result.title,
        entityType: 'map',
        summary: result.summary,
        imageUrl: result.thumbnailUrl,
        url: '',
        destinationMapTitle: result.title,
        destinationMapUrl: `/worlds/${worldId}?map=${encodeURIComponent(ref.id)}`,
        resolved: true,
        hideReadMore: true
      }
    }

    if (ref.collection === 'entities') {
      const entity: any = await $fetch(`/api/worlds/${worldId}/entities/${ref.id}`)

      return {
        id: String(entity?.id || ref.id),
        title: String(entity?.title || result.title),
        entityType: String(entity?.entity_type || result.type),
        displayType: entity?.displayType,
        detailLines: Array.isArray(entity?.collectionMetaLines) ? entity.collectionMetaLines : undefined,
        summary: String(entity?.summary || result.summary || ''),
        imageUrl: entity?.imageUrl || result.thumbnailUrl || null,
        url: `/worlds/${worldId}/entities/${entity?.id || ref.id}`,
        resolved: true,
        hideReadMore: false
      }
    }

    if (ref.collection === 'eras') {
      const detail: any = await $fetch(`/api/worlds/${worldId}/timelines/${ref.id}`)
      const timeline = detail?.timeline

      return {
        id: String(timeline?.id || ref.id),
        title: String(timeline?.title || result.title),
        entityType: 'timeline',
        summary: String(timeline?.description || ''),
        imageUrl: result.thumbnailUrl,
        url: `/worlds/${worldId}/timelines/${timeline?.slug || timeline?.id || ref.id}`,
        resolved: true,
        hideReadMore: false
      }
    }

    if (ref.collection !== 'events') return null

    // No standalone per-event GET route exists; resolving one means
    // re-fetching its PARENT timeline (already visibility-checked) and
    // finding the event inside it, exactly how timelines/[timelineId].vue
    // already works for its own in-page event clicks.
    const detail: any = await $fetch(`/api/worlds/${worldId}/timelines/${ref.parentId}`)
    const timeline = detail?.timeline
    const events: any[] = Array.isArray(detail?.events) ? detail.events : []
    const eventRow = events.find((candidate) => String(candidate?.id) === ref.id)

    if (!eventRow) return null

    return {
      id: String(eventRow.id),
      title: String(eventRow.title || result.title),
      entityType: 'timeline_event',
      summary: String(eventRow.summaryMarkdown || eventRow.summary || result.summary || ''),
      imageUrl: eventRow.imageUrl || result.thumbnailUrl || null,
      url: eventRow.url || timelineEventUrl(worldId, timeline || {}, eventRow.slug, eventRow.id),
      resolved: true,
      hideReadMore: false
    }
  } catch {
    return null
  }
}
