import { requireCapability } from '../../../utils/authorization'
import { searchWorld } from '../../../utils/world-search'
import { isSearchableQuery } from '../../../../app/lib/eldra/world-search'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')

  if (!worldId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }

  // World Read Authorization -- see entities.get.ts's own comment at the
  // identical check for the full rationale. This is the FIRST thing this
  // route does, before any source query runs (world-wide-search-trace-and-plan.md
  // §7's own instruction: "require world.read before backend reads").
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })

  const query = getQuery(event) as Record<string, any>
  const q = String(query.q || '').trim()

  // Enforced server-side too, not only as a client debounce convenience
  // (§4.3 names the client behavior; this is the server's own matching
  // floor so a crafted short/empty `q` can never force the full
  // multi-source fan-out below). Not an error -- an empty result set,
  // exactly like "no results yet" while the user is still typing.
  if (!isSearchableQuery(q)) {
    return { query: q, results: [], partialFailures: [] }
  }

  return searchWorld(worldId, principal, q)
})
