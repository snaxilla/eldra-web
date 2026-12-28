// POST /api/worlds/:id/maps/:mapId/activate -- "Bring Players to Map".
//
// A GM/session-runner action. It is NOT an authorization path: it resolves the
// recipients from existing memberships, checks each one's CURRENT right to open
// the map, and refuses to send while any intended recipient cannot -- naming only
// WHO is affected (never anything about private content) so the GM can use the
// existing authorized reveal workflow first, or knowingly send to the rest.
//
// `dryRun: true` answers "who would be moved, and who could not open it" without
// sending anything. A repeated `requestId` returns the first answer and moves no
// one twice. Delivery re-validates every recipient (see server/utils/
// map-activation.ts and map-realtime-bridge.ts's deliverToAccounts).
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireCapability } from '../../../../../utils/authorization'
import {
  loadMapFacts, parseActivationAudience, recallRequest, resolveActivationRecipients,
  sendMapActivation, splitRecipientsByMapAccess
} from '../../../../../utils/map-activation'
import { loadCurrentEncounter } from '../../../../../utils/encounter-persistence'

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const mapId = String(getRouterParam(event, 'mapId') || '')
  if (!worldId || !mapId) throw createError({ statusCode: 400, statusMessage: 'Missing world id or map id' })

  const principal = event.context.principal ?? null
  if (!principal) throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  requireCapability(principal, 'world.session.run', { kind: 'world', worldId })

  const body = (await readBody(event).catch(() => ({}))) as Record<string, unknown>
  const audience = parseActivationAudience(body?.audience)
  const dryRun = body?.dryRun === true
  const onlyAccessible = body?.onlyAccessible === true
  const requestId = String(body?.requestId || '')
  const encounterId = body?.encounterId ? String(body.encounterId) : null

  const map = await loadMapFacts(worldId, mapId)
  if (!map) throw createError({ statusCode: 404, statusMessage: 'Map not found' })

  const recipients = await resolveActivationRecipients(worldId, audience)
  const { readable, unreadable } = await splitRecipientsByMapAccess(worldId, map, recipients)

  // The encounter only travels with the activation if it is published (so the
  // recipients may view it); the GM is told when it is not.
  let encounterPublished: boolean | null = null
  if (encounterId) {
    const current = await loadCurrentEncounter(worldId, encounterId).catch(() => null)
    if (!current) throw createError({ statusCode: 404, statusMessage: 'Encounter not found' })
    encounterPublished = current.state.published === true
  }

  const summary = {
    map: { id: map.id, title: map.title },
    recipients: recipients.map((recipient) => recipient.displayName),
    cannotOpen: unreadable.map((recipient) => ({ accountId: recipient.accountId, displayName: recipient.displayName })),
    encounterPublished
  }

  if (dryRun) return { ok: true, dryRun: true, ...summary }

  if (!recipients.length) {
    throw createError({ statusCode: 409, statusMessage: 'No Players match that audience.', data: { reason: 'no-recipients', ...summary } })
  }

  // Access first: never send while someone intended cannot open the map, unless
  // the GM explicitly chose to send only to those who can.
  if (unreadable.length > 0 && !onlyAccessible) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Some of these Players cannot open this map yet.',
      data: { reason: 'recipients-lack-access', ...summary }
    })
  }
  if (!readable.length) {
    throw createError({ statusCode: 409, statusMessage: 'None of these Players can open this map yet.', data: { reason: 'recipients-lack-access', ...summary } })
  }

  const requestKey = `${worldId}:${mapId}:${principal.accountId}:${requestId || 'none'}`
  if (requestId) {
    const earlier = recallRequest(requestKey)
    if (earlier) return { ok: true, repeated: true, ...summary, ...earlier }
  }

  const result = await sendMapActivation({
    worldId,
    map,
    recipients: readable,
    encounterId: encounterPublished ? encounterId : null,
    requestKey: requestId ? requestKey : `${requestKey}:${Date.now()}`
  })

  return { ok: true, repeated: false, ...summary, ...result, skippedNoAccess: unreadable.length }
})
