// V2 character grants and trades -- the existing workflows, on V2's storage.
//
// "V2" here means a character made by the current creator: it has an entity and
// block_instances (`inventory`, `currency`) but no `character_sheets` row,
// which is what the legacy grant (admin/grants.post.ts) and transfer
// (character-sheet-inventory-transfers.ts) services key everything on. Those
// services keep serving legacy characters unchanged; this module is the
// explicit V2 side of the same workflows, and each entry point first asks
// `resolveHoldingsModel` which side a character is on.
//
// Storage is not new: the two existing blocks, changed through
// character-holdings-atomic.ts (one locked transaction, change signals after
// commit). The offer ledger is the existing
// `character_sheet_inventory_transfers` collection, written IN THE SAME
// TRANSACTION as the balances (tx.ledger): a V2 row is `ledger_model = 'v2'`,
// keyed by character ENTITY ids with null sheet ids -- never a sentinel in a
// column that means "character_sheets.id". Retries are resolved from durable
// identity: an offer's own id/status, or a caller-supplied `operation_key`.
// Columns/grants: scripts/directus/extend-inventory-transfer-ledger-v2.mjs and
// grant-resource-writer-ledger-access.mjs.
//
// A grant creates items/currency on one character. A transfer moves them: the
// giver is debited and the receiver credited in the same transaction, and
// everything is checked again when the offer is accepted.
//
// V2 <-> legacy trades are refused (explicitly, at offer and again at accept):
// the two sides keep inventory in different stores and there is no safe single
// transaction across them.

import { createError } from 'h3'
import { directusServiceRequest } from './directus'
import { HoldingsRejected, runHoldingsTransaction, readV2Ledger, clearV2LedgerHistory, type LedgerRecord } from './character-holdings-atomic'
import { currencyUnitsToBase, receiveCurrency, receiveItems, spendCurrency, takeItems, currencyDenominationsForSystem, type HoldingsFailure } from '../../app/lib/characters/holdings'
import type { InventoryItemRef, StoredInventoryItem } from '../../app/lib/characters/inventory'

const CHARACTER_TYPES = ['character', 'npc', 'npc_sheet', 'pc', 'player_character']

type EntityRow = { id: number, title?: string, status?: string }
type TransferBody = Record<string, unknown>

// `directusServiceRequest` is typed `{}`; this states the one response shape these
// list reads rely on (Directus `{ data: T[] }`) instead of casting each use.
async function listItems<T>(collection: string, query: Record<string, unknown>): Promise<T[]> {
  const res = await directusServiceRequest(`/items/${collection}`, { method: 'GET', query }) as { data?: T[] }
  return Array.isArray(res.data) ? res.data : []
}

const text = (value: unknown) => String(value ?? '').trim()
const rejected = (failure: HoldingsFailure) => new HoldingsRejected(failure.reason === 'invalid' || failure.reason === 'overflow' ? 400 : 409, failure.message)

export type HoldingsModel = { model: 'v2' | 'legacy', entityId: string, name: string, systemKey: string }

// Which workflow serves this character.
//
// A character made by the current creator carries a `catalogue_selection` block
// (the same signal Character Assembly uses for `available`), and that wins: the
// legacy sheet routes (`GET .../entities/:id/sheet`) create a `character_sheets`
// stub for ANY character they are asked about, so a V2 character opened through
// a legacy link used to flip to "legacy" here and have its rewards written to
// legacy inventory rows its V2 sheet never reads. Only a character WITHOUT that
// block and WITH an active sheet row is legacy; anything else live is V2.
async function v2CharacterIds(entityIds: Array<string | number>): Promise<Set<string>> {
  if (!entityIds.length) return new Set()
  const rows = await listItems<{ entity_id: number }>('block_instances', {
    filter: { _and: [{ entity_id: { _in: entityIds.map(Number) } }, { block_key: { _eq: 'catalogue_selection' } }] }, limit: -1, fields: 'entity_id'
  })
  return new Set(rows.map(row => String(row.entity_id)))
}

export async function resolveHoldingsModel(worldId: string, entityId: string): Promise<HoldingsModel> {
  const [entity] = await listItems<EntityRow & { entity_type?: string, system_key?: string }>('entities', {
    filter: { _and: [{ id: { _eq: Number(entityId) } }, { world_id: { _eq: Number(worldId) } }] }, limit: 1, fields: 'id,title,entity_type,status,system_key'
  })
  const status = text(entity?.status).toLowerCase()
  if (!entity || !CHARACTER_TYPES.includes(text(entity.entity_type).toLowerCase()) || ['deleted', 'archived', 'trash', 'trashed'].includes(status)) {
    throw createError({ statusCode: 404, statusMessage: 'Character not found in this World' })
  }
  const sheets = await listItems<{ id: number }>('character_sheets', {
    filter: { _and: [{ world_id: { _eq: Number(worldId) } }, { entity_id: { _eq: Number(entityId) } }, { is_active: { _eq: true } }] }, limit: 1, fields: 'id'
  })
  const hasSheet = sheets.length > 0 && !(await v2CharacterIds([entityId])).has(String(entityId))
  return { model: hasSheet ? 'legacy' : 'v2', entityId: String(entity.id), name: text(entity.title) || 'Character', systemKey: text(entity.system_key) || 'dnd5e' }
}

// ---- grants -----------------------------------------------------------------

export type V2GrantInput =
  | { kind: 'item', ref?: InventoryItemRef, name?: string, quantity: number, notes?: string }
  // `amount` is in `unit` (a display unit the ruleset declares, e.g. gp); no unit = the base denomination.
  | { kind: 'currency', denominationId: string, amount: number, unit?: string }

export type V2GrantOptions = {
  // Identity of this grant attempt. A retry with the same key (after a timeout,
  // or an uncertain commit) finds the committed grant and does not repeat it.
  operationKey?: string
  // What the ledger records. `label` is the item/denomination display name.
  label: string
  notes?: string
  grantedBy?: string
  // Who issued it, for the recipient's private notice (display name resolved when it is read).
  grantedByAccountId?: string
}

const cleanKey = (value: unknown) => text(value).slice(0, 120)

export async function grantToV2Character(worldId: string, target: HoldingsModel, input: V2GrantInput, options: V2GrantOptions) {
  // Currency is stored as ONE base-denomination total; "200 gp" is converted here, exactly.
  let currency: { denominationId: string, base: number, unit: string, unitAmount: number, label: string } | null = null
  if (input.kind === 'currency') {
    const supported = currencyDenominationsForSystem(target.systemKey)
    const denomination = supported.find(candidate => candidate.id === input.denominationId)
    if (!denomination) {
      throw createError({ statusCode: 400, statusMessage: supported.length ? 'That currency is not part of this ruleset.' : 'This ruleset does not define currency.' })
    }
    const base = currencyUnitsToBase(denomination, input.unit, input.amount)
    if (!base.ok) throw createError({ statusCode: 400, statusMessage: base.message })
    const unit = denomination.units.find(candidate => candidate.unit === (input.unit || denomination.unit))!
    currency = { denominationId: denomination.id, base: base.value, unit: unit.unit, unitAmount: input.amount, label: unit.label }
  }
  const key = cleanKey(options.operationKey)
  const operationKey = key ? `grant:${target.entityId}:${key}` : null
  return runHoldingsTransaction({ worldId, characterIds: [target.entityId] }, async (tx) => {
    // Under the target's lock, so the same key cannot race itself.
    const existing = operationKey ? await tx.ledger.byOperationKey(operationKey) : null
    if (existing) {
      return { granted: true, replayed: true, ledgerId: existing.id, grantType: input.kind, inventory: await tx.inventory(target.entityId), currency: await tx.currency(target.entityId) }
    }
    let result: Record<string, unknown>
    if (input.kind === 'item') {
      const next = receiveItems(await tx.inventory(target.entityId), input)
      if (!next.ok) throw rejected(next)
      await tx.setInventory(target.entityId, next.value)
      result = { granted: true, grantType: 'item', inventory: next.value }
    } else {
      const next = receiveCurrency(await tx.currency(target.entityId), currency!.denominationId, currency!.base)
      if (!next.ok) throw rejected(next)
      await tx.setCurrency(target.entityId, next.value)
      result = { granted: true, grantType: 'currency', currency: next.value }
    }
    const now = new Date().toISOString()
    const row = await tx.ledger.insert({
      world_id: Number(worldId),
      source_sheet_id: null,
      source_entity_id: null,
      target_sheet_id: null,
      target_entity_id: Number(target.entityId),
      item_name: (currency ? currency.label : options.label).slice(0, 255),
      quantity: input.kind === 'item' ? input.quantity : currency!.base,
      status: 'granted',
      message: options.notes ?? '',
      ledger_model: 'v2',
      operation_key: operationKey,
      item_snapshot: {
        v2: true,
        kind: input.kind,
        sourceName: options.grantedBy || 'Game Admin',
        ...(options.grantedByAccountId ? { grantedByAccountId: options.grantedByAccountId } : {}),
        targetName: target.name,
        grantType: input.kind,
        ...(currency
          ? { denominationId: currency.denominationId, unit: currency.unit, unitAmount: currency.unitAmount }
          : input.kind === 'item' && input.ref ? { ref: input.ref } : { name: input.kind === 'item' ? input.name : undefined }),
        itemLabel: currency ? undefined : options.label
      },
      created_at: now,
      updated_at: now,
      accepted_at: now,
      completed_at: now
    })
    return { ...result, ledgerId: row.id }
  })
}

// ---- trades -----------------------------------------------------------------

type OfferSnapshot = {
  v2: true
  kind: 'item' | 'currency'
  instanceId?: string
  ref?: InventoryItemRef
  name?: string
  denominationId?: string
  unit?: string
  unitAmount?: number
  sourceName: string
  targetName: string
}

function sameItem(item: StoredInventoryItem, snapshot: OfferSnapshot): boolean {
  if (snapshot.ref) return Boolean(item.ref && item.ref.packageId === snapshot.ref.packageId && item.ref.slug === snapshot.ref.slug)
  return !item.ref && text(item.name).toLowerCase() === text(snapshot.name).toLowerCase()
}

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null)

function viewOf(row: LedgerRecord, actorEntityId: string) {
  const snapshot = (row?.item_snapshot ?? {}) as Partial<OfferSnapshot>
  return {
    id: row.id,
    worldId: row.world_id,
    direction: String(row.target_entity_id) === actorEntityId ? 'incoming' : String(row.source_entity_id) === actorEntityId ? 'outgoing' : 'related',
    sourceEntityId: row.source_entity_id,
    targetEntityId: row.target_entity_id,
    sourceName: snapshot.sourceName || '',
    targetName: snapshot.targetName || '',
    kind: snapshot.kind === 'currency' ? 'currency' : 'item',
    itemName: row.item_name || 'Item',
    denominationId: snapshot.denominationId ?? null,
    quantity: Number(row.quantity) || 0,
    status: row.status || 'offered',
    message: row.message || '',
    createdAt: iso(row.created_at),
    completedAt: iso(row.completed_at),
    sourceClearedAt: iso(row.source_cleared_at),
    targetClearedAt: iso(row.target_cleared_at)
  }
}

// An offer, read committed, for deciding which characters to lock. The decision
// itself always re-reads the row FOR UPDATE under those locks.
async function peekOffer(worldId: string, transferId: unknown): Promise<LedgerRecord> {
  const id = Number(transferId)
  if (!Number.isFinite(id) || id < 1) throw createError({ statusCode: 400, statusMessage: 'transferId is required' })
  const row = (await readV2Ledger(worldId, { id }))[0]
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Inventory transfer not found' })
  return row
}

async function lockedOffer(tx: { ledger: { get: (worldId: string, id: number) => Promise<LedgerRecord | null> } }, worldId: string, id: number): Promise<LedgerRecord> {
  const row = await tx.ledger.get(worldId, id)
  if (!row || row.ledger_model !== 'v2') throw new HoldingsRejected(404, 'Inventory transfer not found')
  return row
}

export async function listV2Transfers(worldId: string, entityId: string) {
  const rows = await readV2Ledger(worldId, { entityId, limit: 200 })
  // Grants have no giver; they are history for the receiver only.
  const transfers = rows.map(row => viewOf(row, entityId)).filter(transfer =>
    transfer.direction === 'incoming' ? !transfer.targetClearedAt : transfer.direction === 'outgoing' ? !transfer.sourceClearedAt : true)
  return {
    model: 'v2' as const,
    incoming: transfers.filter(transfer => transfer.direction === 'incoming'),
    outgoing: transfers.filter(transfer => transfer.direction === 'outgoing'),
    transfers
  }
}

export async function listV2TransferTargets(worldId: string, entityId: string) {
  const rows = await listItems<EntityRow>('entities', {
    filter: { _and: [{ world_id: { _eq: Number(worldId) } }, { entity_type: { _in: CHARACTER_TYPES } }, { id: { _neq: Number(entityId) } }] }, limit: -1, fields: 'id,title,status'
  })
  const live = rows.filter(row => !['deleted', 'archived', 'trash', 'trashed'].includes(text(row.status).toLowerCase()))
  const sheets = await listItems<{ entity_id: number }>('character_sheets', {
    filter: { _and: [{ world_id: { _eq: Number(worldId) } }, { is_active: { _eq: true } }] }, limit: -1, fields: 'entity_id'
  })
  const created = await v2CharacterIds(sheets.map(row => row.entity_id))
  const legacy = new Set(sheets.map(row => String(row.entity_id)).filter(id => !created.has(id)))
  return {
    model: 'v2' as const,
    targets: live.filter(row => !legacy.has(String(row.id))).map(row => ({ entityId: row.id, name: text(row.title) || 'Character' }))
  }
}

export async function offerV2Transfer(worldId: string, source: HoldingsModel, body: TransferBody) {
  const targetEntityId = text(body?.targetEntityId)
  if (!targetEntityId) throw createError({ statusCode: 400, statusMessage: 'targetEntityId is required' })
  if (targetEntityId === source.entityId) throw createError({ statusCode: 400, statusMessage: 'Choose a different character to receive this.' })
  const target = await resolveHoldingsModel(worldId, targetEntityId)
  if (target.model !== 'v2') throw createError({ statusCode: 400, statusMessage: 'Trades between this character and a legacy-sheet character are not supported.' })

  const kind = text(body?.kind) === 'currency' ? 'currency' : 'item'
  let quantity = Math.floor(Number(kind === 'currency' ? body?.amount ?? body?.quantity : body?.quantity))
  if (!Number.isFinite(quantity) || quantity < 1) throw createError({ statusCode: 400, statusMessage: 'Quantity must be a whole number of at least 1.' })
  // Currency is offered in a display unit ("200 gp") and moves as the exact stored base total.
  let unitChoice: { unit: string, unitAmount: number, label: string } | null = null
  if (kind === 'currency') {
    const denomination = currencyDenominationsForSystem(source.systemKey).find(candidate => candidate.id === text(body?.denominationId))
    if (!denomination) throw createError({ statusCode: 400, statusMessage: 'That currency is not part of this ruleset.' })
    const base = currencyUnitsToBase(denomination, text(body?.unit) || undefined, quantity)
    if (!base.ok) throw createError({ statusCode: 400, statusMessage: base.message })
    const unit = denomination.units.find(candidate => candidate.unit === (text(body?.unit) || denomination.unit))!
    unitChoice = { unit: unit.unit, unitAmount: quantity, label: unit.label }
    quantity = base.value
  }
  const key = cleanKey(body?.requestId)
  const operationKey = key ? `offer:${source.entityId}:${key}` : null

  // One transaction: the offer is validated against what the giver holds now
  // (so one that can never be honoured is not made) and recorded together.
  // Re-checked, under lock, when it is accepted.
  const offered = await runHoldingsTransaction({ worldId, characterIds: [source.entityId, target.entityId] }, async (tx) => {
    if (operationKey) {
      const existing = await tx.ledger.byOperationKey(operationKey)
      if (existing) return existing
    }
    let snapshot: OfferSnapshot
    let itemName: string
    if (kind === 'currency') {
      const denominationId = text(body?.denominationId)
      const denomination = currencyDenominationsForSystem(source.systemKey).find(candidate => candidate.id === denominationId)
      if (!denomination) throw new HoldingsRejected(400, 'That currency is not part of this ruleset.')
      const check = spendCurrency(await tx.currency(source.entityId), denominationId, quantity)
      if (!check.ok) throw rejected(check)
      itemName = unitChoice?.label ?? denomination.label
      snapshot = { v2: true, kind, denominationId, ...(unitChoice ? { unit: unitChoice.unit, unitAmount: unitChoice.unitAmount } : {}), sourceName: source.name, targetName: target.name }
    } else {
      const instanceId = text(body?.instanceId)
      const taken = takeItems(await tx.inventory(source.entityId), instanceId, quantity)
      if (!taken.ok) throw rejected(taken)
      const item = taken.value.item
      itemName = text(body?.itemName) || item.name || item.ref?.slug || 'Item'
      snapshot = { v2: true, kind, instanceId, ...(item.ref ? { ref: item.ref } : { name: item.name }), sourceName: source.name, targetName: target.name }
    }
    const now = new Date().toISOString()
    return tx.ledger.insert({
      world_id: Number(worldId),
      source_sheet_id: null,
      source_entity_id: Number(source.entityId),
      target_sheet_id: null,
      target_entity_id: Number(target.entityId),
      item_name: itemName.slice(0, 255),
      quantity,
      status: 'offered',
      message: text(body?.message),
      item_snapshot: snapshot,
      ledger_model: 'v2',
      operation_key: operationKey,
      created_at: now,
      updated_at: now
    })
  })
  return { transfer: viewOf(offered, source.entityId), ...(await listV2Transfers(worldId, source.entityId)) }
}

// Accepting is ONE transaction: both characters locked, the offer re-read FOR
// UPDATE, everything revalidated, both balances written, and the offer marked
// completed -- committed together. There is no separate ledger write to fail or
// to reopen. A repeat of the same accept (double-click, retry after an
// unknown commit outcome) finds the offer already completed and reports it
// without moving anything again.
export async function acceptV2Transfer(worldId: string, actor: HoldingsModel, transferId: unknown) {
  const first = await peekOffer(worldId, transferId)
  if (String(first.target_entity_id) !== actor.entityId) throw createError({ statusCode: 403, statusMessage: 'This transfer is not for this character' })
  const sourceId = String(first.source_entity_id)

  const settled = await runHoldingsTransaction({ worldId, characterIds: [sourceId, actor.entityId] }, async (tx) => {
    const row = await lockedOffer(tx, worldId, first.id)
    if (row.status === 'completed') return row
    if (row.status !== 'offered') throw new HoldingsRejected(400, `Transfer is already ${row.status || 'closed'}`)
    const snapshot = (row.item_snapshot ?? {}) as OfferSnapshot
    const [source, target] = await Promise.all([resolveHoldingsModel(worldId, sourceId), resolveHoldingsModel(worldId, actor.entityId)])
    if (source.model !== 'v2' || target.model !== 'v2') throw new HoldingsRejected(409, 'Trades between this character and a legacy-sheet character are not supported.')
    const quantity = Number(row.quantity)

    if (snapshot.kind === 'currency') {
      const denominationId = text(snapshot.denominationId)
      if (!currencyDenominationsForSystem(source.systemKey).some(candidate => candidate.id === denominationId)) throw new HoldingsRejected(409, 'That currency is no longer part of this ruleset.')
      const spent = spendCurrency(await tx.currency(sourceId), denominationId, quantity)
      if (!spent.ok) throw new HoldingsRejected(409, spent.reason === 'insufficient' ? 'The giver no longer has enough currency.' : spent.message)
      const gained = receiveCurrency(await tx.currency(actor.entityId), denominationId, quantity)
      if (!gained.ok) throw rejected(gained)
      await tx.setCurrency(sourceId, spent.value)
      await tx.setCurrency(actor.entityId, gained.value)
    } else {
      const sourceInventory = await tx.inventory(sourceId)
      const current = sourceInventory.items.find(item => item.instanceId === snapshot.instanceId)
      if (!current || !sameItem(current, snapshot)) throw new HoldingsRejected(409, 'The giver no longer has this item.')
      const taken = takeItems(sourceInventory, current.instanceId, quantity)
      if (!taken.ok) throw new HoldingsRejected(409, taken.reason === 'equipped' ? 'The giver has equipped this item since offering it.' : taken.reason === 'insufficient' ? 'The giver no longer has enough of this item.' : taken.message)
      const received = receiveItems(await tx.inventory(actor.entityId), {
        ...(current.ref ? { ref: current.ref } : { name: current.name }),
        quantity,
        notes: `Received from ${snapshot.sourceName || 'another character'}.`
      })
      if (!received.ok) throw rejected(received)
      await tx.setInventory(sourceId, taken.value.inventory)
      await tx.setInventory(actor.entityId, received.value)
    }

    const now = new Date().toISOString()
    return tx.ledger.update(row.id, { status: 'completed', accepted_at: now, completed_at: now, updated_at: now })
  })
  return { transfer: viewOf(settled, actor.entityId), ...(await listV2Transfers(worldId, actor.entityId)) }
}

async function closeOffer(worldId: string, actor: HoldingsModel, transferId: unknown, as: 'target' | 'source', status: 'declined' | 'cancelled') {
  const first = await peekOffer(worldId, transferId)
  const owner = as === 'target' ? first.target_entity_id : first.source_entity_id
  if (String(owner) !== actor.entityId) throw createError({ statusCode: 403, statusMessage: as === 'target' ? 'This transfer is not for this character' : 'This transfer was not offered by this character' })
  // Serialized with accept: both lock the same two characters.
  const closed = await runHoldingsTransaction({ worldId, characterIds: [String(first.source_entity_id), String(first.target_entity_id)] }, async (tx) => {
    const row = await lockedOffer(tx, worldId, first.id)
    if (row.status === status) return row
    if (row.status !== 'offered') throw new HoldingsRejected(400, `Transfer is already ${row.status || 'closed'}`)
    const now = new Date().toISOString()
    return tx.ledger.update(row.id, status === 'declined' ? { status, declined_at: now, updated_at: now } : { status, cancelled_at: now, updated_at: now })
  })
  return { transfer: viewOf(closed, actor.entityId), ...(await listV2Transfers(worldId, actor.entityId)) }
}

export const declineV2Transfer = (worldId: string, actor: HoldingsModel, transferId: unknown) => closeOffer(worldId, actor, transferId, 'target', 'declined')
export const cancelV2Transfer = (worldId: string, actor: HoldingsModel, transferId: unknown) => closeOffer(worldId, actor, transferId, 'source', 'cancelled')

export async function clearV2TransferHistory(worldId: string, actor: HoldingsModel) {
  const cleared = await clearV2LedgerHistory(worldId, actor.entityId)
  return { cleared, ...(await listV2Transfers(worldId, actor.entityId)) }
}

export async function handleV2TransferAction(worldId: string, actor: HoldingsModel, body: TransferBody) {
  const action = text(body?.action || 'offer').toLowerCase()
  const transferId = body?.transferId ?? body?.transfer_id
  if (action === 'targets') return listV2TransferTargets(worldId, actor.entityId)
  if (action === 'offer') return offerV2Transfer(worldId, actor, body)
  if (action === 'accept') return acceptV2Transfer(worldId, actor, transferId)
  if (action === 'decline') return declineV2Transfer(worldId, actor, transferId)
  if (action === 'cancel') return cancelV2Transfer(worldId, actor, transferId)
  if (action === 'clearhistory' || action === 'clear_history') return clearV2TransferHistory(worldId, actor)
  throw createError({ statusCode: 400, statusMessage: 'Unknown inventory transfer action' })
}
