// POST /api/map-pins/:pinId/visibility -- GM pin audience control.
//
// Selective pin reveals pass: generalizes the previous binary 'world' /
// 'private' toggle into the shared Audience rule
// (app/lib/eldra/audience.ts) -- "Inherit Map Default" | "GM Only" |
// "Visible to Players" | "Specific Players" -- the FIRST real use of
// that rule, deliberately speaking the clean {mode, accountIds} wire
// shape (not the legacy 'world'/'private' strings map_pins happens to be
// stored as) so a future article-editor Restricted Block can reuse the
// identical request/response contract rather than inventing its own.
// See app/lib/eldra/map-pin-audience.ts for the storage-shape
// translation at each end.
//
// Gated at Owner/GM (`requireMapVisibilityWriteAccess`), NOT
// `world.map.edit` -- same write-authority rule every other visibility
// control in this system uses (see server/utils/map-visibility.ts's
// header for the fuller rationale).
//
// 'specific-players' requires every given accountId to already be a
// member of THIS World (checked against `listMembersForWorld`, the same
// list the editor's own picker is built from). A non-member's accountId
// could never be produced by the actual picker UI, so rejecting it here
// catches a forged/stale request, not a real workflow -- and it would be
// meaningless to grant anyway, since a non-member holds no `world.read`
// at all and the base-map requirement in `isPinReadable` would still
// deny them regardless.
import { isAudienceMode, type Audience } from '../../../../app/lib/eldra/audience'
import { audienceFromPinRow, audienceToPinRow } from '../../../../app/lib/eldra/map-pin-audience'
import { directusServiceRequest } from '../../../utils/directus'
import { requireMapVisibilityWriteAccess } from '../../../utils/map-visibility'
import { setPinAudience } from '../../../utils/map-pins'
import { broadcastMapVisibilityChanged } from '../../../utils/map-realtime-bridge'
import { listMembersForWorld } from '../../../utils/world-memberships'
import { applyLinkedReveal, linkedRevealComplete, loadPinRevealContext } from '../../../utils/map-pin-reveal'

export default defineEventHandler(async (event) => {
  const pinId = String(getRouterParam(event, 'pinId') || '')
  if (!pinId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing pinId' })
  }

  const principal = event.context.principal ?? null

  const pinRes = await directusServiceRequest(`/items/map_pins/${pinId}`, {
    method: 'GET',
    query: { fields: 'id,map_id' }
  }) as any
  const mapId = String(pinRes?.data?.map_id || '')
  if (!mapId) {
    throw createError({ statusCode: 404, statusMessage: 'Pin not found' })
  }

  const mapRes = await directusServiceRequest(`/items/maps/${mapId}`, {
    method: 'GET',
    query: { fields: 'id,world' }
  }) as any
  const worldId = String(mapRes?.data?.world || '')
  if (!worldId) {
    throw createError({ statusCode: 404, statusMessage: 'Map not found' })
  }

  await requireMapVisibilityWriteAccess(principal, worldId, mapId)

  const body = await readBody(event).catch(() => ({})) as any
  const mode = String(body?.audience?.mode || '')

  if (!isAudienceMode(mode)) {
    throw createError({
      statusCode: 400,
      statusMessage: "audience.mode must be one of: inherit, gm-only, world, specific-players"
    })
  }

  let audience: Audience

  if (mode === 'specific-players') {
    const rawIds: unknown[] = Array.isArray(body?.audience?.accountIds) ? body.audience.accountIds : []
    const accountIds = Array.from(
      new Set(rawIds.map((id) => String(id)).filter((id) => id.length > 0))
    )

    const members = await listMembersForWorld(worldId)
    const memberAccountIds = new Set(members.map((member) => member.accountId))
    const invalidAccountIds = accountIds.filter((id) => !memberAccountIds.has(id))

    if (invalidAccountIds.length > 0) {
      throw createError({
        statusCode: 400,
        statusMessage: 'One or more selected accounts are not members of this world'
      })
    }

    audience = { mode: 'specific-players', accountIds }
  } else if (mode === 'inherit') {
    audience = { mode: 'inherit' }
  } else if (mode === 'gm-only') {
    audience = { mode: 'gm-only' }
  } else {
    audience = { mode: 'world' }
  }

  const stored = audienceToPinRow(audience)
  const result = await setPinAudience(pinId, stored)

  broadcastMapVisibilityChanged(worldId, 'pins')

  // "Reveal linked map and article with this pin": only when the pin is being
  // revealed to the whole World AND its own stored setting is on (the setting is
  // read from the row, never trusted from the request). Direct associations
  // only; each target is authorized and verified separately, and a refused or
  // failed target is reported rather than hidden. Safe to repeat: every write is
  // an idempotent "set to visible", and a retry reports already-visible targets.
  let linked: Awaited<ReturnType<typeof applyLinkedReveal>> = []
  if (audience.mode === 'world') {
    const ctx = await loadPinRevealContext(pinId)
    if (ctx.revealLinkedContent) {
      linked = await applyLinkedReveal(ctx, principal)
      if (linked.some((target) => target.state === 'revealed')) {
        broadcastMapVisibilityChanged(worldId, 'map')
        broadcastMapVisibilityChanged(worldId, 'pins')
      }
    }
  }

  return {
    success: true,
    pinId,
    audience: audienceFromPinRow(result.visibility, result.accountIds),
    linked,
    linkedComplete: linkedRevealComplete(linked)
  }
})
