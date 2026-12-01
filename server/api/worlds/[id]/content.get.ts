// GET /api/worlds/:id/content
// The resolved Content Pack catalogue for a World -- Content Resolution
// Phase 1 (see server/utils/world-content-runtime.ts for the design this
// implements). Mirrors GET /api/worlds/:id/rules/summary's own shape
// exactly.
//
// Thin by design: parse the route param, call resolveWorldContent, hand the
// result to summarizeWorldContent for response shaping. All logic --
// including which fields are safe to expose -- lives in and is tested
// against server/utils/world-content-runtime.ts; this file performs no I/O
// of its own and makes no shaping decisions.
//
// READ-VISIBILITY POLICY pass. The comment that used to be here ("No
// requireCapability here, matching GET /api/worlds/:id/content-packs and
// GET /api/worlds/:id/rules/summary's own precedent -- reading a World's
// configuration is not gated the way writing it is") described a real
// gap, not a deliberate design -- see entities.get.ts's own corrected
// header for the fuller rationale. Catalogue content itself has no
// visibility/ownership concept to filter by (it is resolved entirely from
// this World's own bound/published Content Packs, never a Directus
// `entities` row -- see record-visibility.ts's header and
// world-wide-search-trace-and-plan.md §2.2/§6 for why that is a traced
// design, not an oversight); `world.read` is the complete gate here.

import { requireCapability } from '../../../utils/authorization'
import { resolveWorldContent, summarizeWorldContent } from '../../../utils/world-content-runtime'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const catalogue = await resolveWorldContent(worldId)
  return summarizeWorldContent(catalogue)
})
