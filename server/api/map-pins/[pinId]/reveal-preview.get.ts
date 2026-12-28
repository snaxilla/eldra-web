// GET /api/map-pins/:pinId/reveal-preview -- what a Reveal to Players of this pin
// would change, BEFORE the GM confirms. Read-only. Owner/GM only (the same bar as
// the visibility write it previews), and it names only this pin's own direct
// targets, in its own World.
import { loadPinRevealContext, planLinkedReveal } from '../../../utils/map-pin-reveal'
import { requireMapVisibilityWriteAccess } from '../../../utils/map-visibility'

export default defineEventHandler(async (event) => {
  const pinId = String(getRouterParam(event, 'pinId') || '')
  if (!pinId) throw createError({ statusCode: 400, statusMessage: 'Missing pinId' })

  const principal = event.context.principal ?? null
  const ctx = await loadPinRevealContext(pinId)
  await requireMapVisibilityWriteAccess(principal, ctx.worldId, ctx.mapId)

  return {
    pinId,
    revealLinkedContent: ctx.revealLinkedContent,
    targets: ctx.revealLinkedContent ? await planLinkedReveal(ctx, principal) : []
  }
})
