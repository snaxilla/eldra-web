// Private "you were granted something" notices for V2 characters.
//
// The durable record is the grant's ledger row (written in the same transaction
// as the reward, see character-v2-holdings.ts). A notice is only ever a
// content-free pointer to that row (`{type:'notice', id}`) sent over the
// recipient's existing World connection (the chat stream, no new connection);
// the Player's browser then reads the notice through `readGrantNotice`, which
// re-checks, at that moment, that the viewer currently owns the character.
// Nothing is stored for offline Players: a notice is live-only.
import { directusServiceRequest } from './directus'
import { readV2Ledger } from './character-holdings-atomic'
import { notifyNoticeAccounts } from './chat-realtime-bridge'
import { resolveDisplayNames } from './world-memberships'
import { currencyDenominationsForSystem } from '../../app/lib/characters/holdings'
import { formatGrantNotice, safeNoticeText } from '../../app/lib/characters/grant-notice'

type EntityOwner = { id: number, world_id: number, title?: string, owner_account_id?: string | null, system_key?: string }

async function currentEntity(worldId: string, entityId: number | string): Promise<EntityOwner | null> {
  const res = await directusServiceRequest('/items/entities', {
    method: 'GET',
    query: { filter: { _and: [{ id: { _eq: Number(entityId) } }, { world_id: { _eq: Number(worldId) } }] }, limit: 1, fields: 'id,world_id,title,owner_account_id,system_key' }
  }) as { data?: EntityOwner[] }
  return Array.isArray(res.data) ? res.data[0] ?? null : null
}

// Called after a grant is confirmed committed (or found already committed on a
// retry: the client shows each notice id once, so repeating is harmless).
// Never throws: a notice that cannot be delivered must not touch the grant.
export async function announceV2Grant(worldId: string, ledgerId: number, grantorAccountId: string): Promise<void> {
  try {
    const row = (await readV2Ledger(worldId, { id: ledgerId }))[0]
    if (!row || row.status !== 'granted') return
    const entity = await currentEntity(worldId, row.target_entity_id)
    const owner = entity?.owner_account_id ? String(entity.owner_account_id) : ''
    // The grantor sees their own result; nobody else is told.
    if (!owner || owner === grantorAccountId) return
    notifyNoticeAccounts(worldId, new Set([owner]), ledgerId)
  } catch (error) {
    console.warn('[holdings-notice] could not announce a committed grant', error)
  }
}

export type GrantNotice = { id: number, message: string, characterId: string, characterName: string, openUrl: string }

// The recipient's view of one notice, or null (never distinguishes "not yours"
// from "does not exist"). Ownership is read now, not when the grant happened.
export async function readGrantNotice(worldId: string, viewerKeys: readonly string[], ledgerId: number): Promise<GrantNotice | null> {
  const row = (await readV2Ledger(worldId, { id: ledgerId }))[0]
  if (!row || row.status !== 'granted') return null
  const entity = await currentEntity(worldId, row.target_entity_id)
  const owner = entity?.owner_account_id ? String(entity.owner_account_id) : ''
  if (!entity || !owner || !viewerKeys.includes(owner)) return null

  const snapshot = (row.item_snapshot ?? {}) as Record<string, unknown>
  const grantorId = typeof snapshot.grantedByAccountId === 'string' ? snapshot.grantedByAccountId : ''
  const names = grantorId ? await resolveDisplayNames([grantorId]).catch(() => new Map<string, string>()) : new Map<string, string>()
  const kind = snapshot.kind === 'currency' ? 'currency' : 'item'
  const denomination = kind === 'currency'
    ? currencyDenominationsForSystem(entity.system_key).find(candidate => candidate.id === snapshot.denominationId)
    : undefined
  const message = formatGrantNotice({
    grantor: names.get(grantorId) || 'The GM',
    character: safeNoticeText(entity.title, 'your character'),
    kind,
    quantity: Number(row.quantity) || 0,
    unit: typeof snapshot.unit === 'string' ? snapshot.unit : undefined,
    unitAmount: typeof snapshot.unitAmount === 'number' ? snapshot.unitAmount : undefined,
    baseText: denomination?.format(Number(row.quantity) || 0),
    itemLabel: typeof snapshot.itemLabel === 'string' ? snapshot.itemLabel : row.item_name
  })
  return {
    id: row.id,
    message,
    characterId: String(entity.id),
    characterName: safeNoticeText(entity.title, 'Character'),
    openUrl: `/worlds/${worldId}/characters/${entity.id}/sheet`
  }
}
