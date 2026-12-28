// "Bring Players to Map" -- a GM-directed, one-shot, in-memory navigation hint.
//
// Activation is NOT an authorization path. It only ever tells a recipient to open
// something they can already open:
//   * recipients come from existing memberships (World Players, a Campaign, or a
//     Party) and never include GMs/Owners or unrelated members;
//   * the map's own read rule (`mayReadRecord`, the same one the map list uses) is
//     applied to EACH recipient, once when the GM asks and again at delivery;
//   * a recipient who cannot read the map receives nothing -- no map id, no title,
//     no encounter detail -- and the GM is told who, and offered the existing
//     reveal workflow instead of any bypass.
//
// Nothing is persisted and nothing is replayed: it rides the existing World SSE
// transport, an offline or reconnecting client simply does not receive it, each
// connection gets a given activation at most once, and it carries its own short
// lifetime so a late delivery cannot fire.
import { createError } from 'h3'
import { randomUUID } from 'node:crypto'
import { resolvePrincipalForAccountId, type Principal } from './authorization'
import { directusServiceRequest } from './directus'
import { rowsOf } from './encounter-rows'
import { listActivePlacementsForCampaign } from './character-campaign-placements'
import { listCampaignMembers } from './campaigns'
import { loadCurrentEncounter } from './encounter-persistence'
import { mayViewEncounter } from './encounter-view'
import { deliverToAccounts } from './map-realtime-bridge'
import { mayReadRecord } from './record-visibility'
import { listMembersForWorld } from './world-memberships'

export const ACTIVATION_TTL_MS = 60_000

export type ActivationAudience =
  | { kind: 'world-players' }
  | { kind: 'campaign', campaignId: string }
  | { kind: 'party', campaignId: string, partyId: string | null }

export type ActivationRecipient = { accountId: string, displayName: string }

export function parseActivationAudience(value: unknown): ActivationAudience {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const kind = String(record.kind ?? '')
  if (kind === 'campaign' && record.campaignId) return { kind, campaignId: String(record.campaignId) }
  if (kind === 'party' && record.campaignId) {
    return { kind, campaignId: String(record.campaignId), partyId: record.partyId ? String(record.partyId) : null }
  }
  if (kind === 'world-players') return { kind }
  throw createError({ statusCode: 400, statusMessage: 'audience must be world-players, campaign or party' })
}

// Existing memberships only, GMs/Owners/Worldbuilders/Observers excluded.
export async function resolveActivationRecipients(worldId: string, audience: ActivationAudience): Promise<ActivationRecipient[]> {
  const members = await listMembersForWorld(worldId)
  const players = new Map(members.filter((member) => member.role === 'player').map((member) => [member.accountId, member.displayName]))

  let wanted: Set<string> | null = null
  if (audience.kind === 'campaign') {
    const roster = await listCampaignMembers(audience.campaignId, worldId)
    wanted = new Set(roster.filter((member) => member.status === 'active').map((member) => member.accountId))
  } else if (audience.kind === 'party') {
    const placements = await listActivePlacementsForCampaign(audience.campaignId)
    wanted = new Set(
      placements
        .filter((character) => (character.partyId ?? null) === audience.partyId)
        .map((character) => character.ownerAccountId)
        .filter((id): id is string => Boolean(id))
    )
  }

  return [...players.entries()]
    .filter(([accountId]) => wanted === null || wanted.has(accountId))
    .map(([accountId, displayName]) => ({ accountId, displayName }))
}

type MapFacts = { id: string, worldId: string, title: string, slug: string | null, visibility: unknown }

export async function loadMapFacts(worldId: string, mapId: string): Promise<MapFacts | null> {
  const rows = rowsOf(await directusServiceRequest('/items/maps', {
    method: 'GET', query: { filter: { id: { _eq: mapId } }, fields: 'id,world,title,slug,visibility', limit: 1 }
  }).catch(() => null))
  const row = rows[0]
  if (!row || String(row.world ?? '') !== worldId) return null
  return { id: String(row.id), worldId, title: String(row.title || 'Untitled Map'), slug: row.slug ? String(row.slug) : null, visibility: row.visibility }
}

function mayOpenMap(principal: Principal | null, map: MapFacts): boolean {
  return mayReadRecord(principal, { worldId: map.worldId, visibility: map.visibility, ownerAccountId: null })
}

export async function splitRecipientsByMapAccess(worldId: string, map: MapFacts, recipients: readonly ActivationRecipient[]) {
  const readable: ActivationRecipient[] = []
  const unreadable: ActivationRecipient[] = []
  for (const recipient of recipients) {
    const principal = await resolvePrincipalForAccountId(recipient.accountId).catch(() => null)
    ;(mayOpenMap(principal, map) ? readable : unreadable).push(recipient)
  }
  return { readable, unreadable }
}

// ---- send --------------------------------------------------------------------

type SendResult = { activationId: string, delivered: number, recipients: number, encounterIncluded: boolean }

// A GM retrying the same request (double click, lost response) gets the same
// answer instead of a second navigation. In-process and short-lived by design.
const RECENT_REQUESTS = new Map<string, { at: number, result: SendResult }>()
const REQUEST_MEMORY_MS = 2 * 60_000

function rememberRequest(key: string, result: SendResult) {
  const now = Date.now()
  for (const [k, v] of RECENT_REQUESTS) if (now - v.at > REQUEST_MEMORY_MS) RECENT_REQUESTS.delete(k)
  RECENT_REQUESTS.set(key, { at: now, result })
}

export function recallRequest(key: string): SendResult | null {
  const hit = RECENT_REQUESTS.get(key)
  return hit && Date.now() - hit.at <= REQUEST_MEMORY_MS ? hit.result : null
}

export async function sendMapActivation(input: {
  worldId: string
  map: MapFacts
  recipients: readonly ActivationRecipient[]
  encounterId?: string | null
  requestKey: string
}): Promise<SendResult> {
  const activationId = randomUUID()
  const issuedAt = Date.now()
  const ids = new Set(input.recipients.map((recipient) => recipient.accountId))
  let encounterIncluded = false

  const delivered = await deliverToAccounts(input.worldId, ids, 'map-activation', activationId, async (accountId) => {
    // Re-validated NOW, at delivery: current membership is checked by the bridge;
    // current map access is checked here against the map's current visibility.
    const principal = await resolvePrincipalForAccountId(accountId).catch(() => null)
    const fresh = await loadMapFacts(input.worldId, input.map.id)
    if (!fresh || !mayOpenMap(principal, fresh)) return null

    let encounterId: string | null = null
    if (input.encounterId) {
      const current = await loadCurrentEncounter(input.worldId, input.encounterId).catch(() => null)
      // Only a PUBLISHED encounter this recipient may view is ever named to them.
      if (current && mayViewEncounter(principal, input.worldId, current)) {
        encounterId = String(input.encounterId)
        encounterIncluded = true
      }
    }

    return {
      id: activationId,
      worldId: input.worldId,
      mapId: fresh.id,
      mapKey: fresh.slug || fresh.id,
      mapTitle: fresh.title,
      encounterId,
      ttlMs: ACTIVATION_TTL_MS,
      ageMs: Date.now() - issuedAt
    }
  })

  const result: SendResult = { activationId, delivered, recipients: input.recipients.length, encounterIncluded }
  rememberRequest(input.requestKey, result)
  return result
}
