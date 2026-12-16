// POST /api/worlds/:id/characters/:characterId/progression/plan
// Character Progression Phase 1A -- previewProgression(...), this task's own
// FUTURE LEVEL-UP WIZARD CONTRACT requirement: this route (and its
// server/utils/character-progression-plan.ts implementation) is the SAME
// entry point a future player-facing Level Up Wizard will call, only gated
// by a different capability check later. Read-only: no write happens on
// this path, ever.
//
// AUTHORIZATION: the shared character-control policy
// (character-authorization.ts), gated identically to .../progression/confirm
// -- preview itself does not mutate anything, but is gated the same as
// confirm rather than splitting hairs over which sub-operation actually
// writes, mirroring cast.post.ts's own identical reasoning for its
// stateless independent-damage-roll request. A Player may now preview a
// level-up for a PC they own, not only Owner/GM.
//
// REQUEST SHAPE: `{ targetLevel, answers? }`. `answers` (Character
// Progression Phase 1B) is a map of TENTATIVE choice selections -- see
// server/utils/character-progression-plan.ts's own CHOICE ANSWERS DURING
// PREVIEW header -- laid on top of this character's own real persisted
// choices for THIS preview only, never persisted anywhere by this route.
// Every other fact (current level, automatic consequences, required
// choices, whether a submitted answer is even legal) is entirely
// server-derived; the client cannot submit a plan.

import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCharacterControlById } from '../../../../../../utils/character-authorization'
import { planProgression, statusForProgressionFailure } from '../../../../../../utils/character-progression-plan'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const characterId = String(getRouterParam(event, 'characterId') || '')

  if (!worldId || !characterId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or character id' })
  }

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, characterId)

  const body: any = await readBody(event).catch(() => ({}))
  const targetLevel = body?.targetLevel

  if (typeof targetLevel !== 'number' || !Number.isInteger(targetLevel)) {
    throw createError({ statusCode: 400, statusMessage: 'Expected { targetLevel: number }' })
  }

  // Character Progression Phase 1B -- structurally validated only (a map of
  // string keys to string-array values); WHETHER a given key/selection is
  // legal is planProgression's own job (it is applied only alongside the
  // real declared choices this exact plan produces, never trusted as a
  // fact on its own). An absent/malformed `answers` degrades to `{}`,
  // reproducing Phase 1A's own exact no-choice behavior.
  const rawAnswers = body?.answers
  const answers: Record<string, string[]> = {}
  if (rawAnswers && typeof rawAnswers === 'object' && !Array.isArray(rawAnswers)) {
    for (const [key, value] of Object.entries(rawAnswers)) {
      if (typeof key === 'string' && Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        answers[key] = value as string[]
      }
    }
  }

  const result = await planProgression(worldId, characterId, targetLevel, answers)

  if (!result.ok) {
    throw createError({ statusCode: statusForProgressionFailure(result.reason), statusMessage: result.message })
  }

  return { ok: true, plan: result.plan }
})
