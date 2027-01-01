// Character holdings -- what a V2 character carries and the money it has, as
// two stored blocks (`inventory`, `currency`), changed by REWARDS (a grant,
// which creates) and TRADES (a transfer, which debits one character and
// credits another).
//
// Pure and total, like inventory.ts and currency.ts which it builds on: no
// I/O, no storage, nothing derived. The server applies these inside one
// database transaction (server/utils/character-holdings-atomic.ts), so a
// result here is either committed whole or not at all.
//
// No new inventory model: the stored shapes are exactly StoredInventory and
// StoredCharacterCurrency. This module only decides what "grant 3 torches" or
// "move 2 of this stack" means for those shapes.

import {
  MAX_ITEM_QUANTITY,
  MIN_ITEM_QUANTITY,
  nextInstanceId,
  type InventoryItemRef,
  type StoredInventory,
  type StoredInventoryItem
} from './inventory'
import { clampAmount, type StoredCharacterCurrency } from './currency'
import { DND5E_2024_CURRENCY_DENOMINATION, DND5E_2024_CURRENCY_UNITS, formatDnd5eCopperAmount } from '../content-presentation/dnd5e'

export type HoldingsFailure = { ok: false, reason: 'invalid' | 'missing' | 'equipped' | 'insufficient' | 'overflow', message: string }
export type HoldingsResult<T> = { ok: true, value: T } | HoldingsFailure

const fail = (reason: HoldingsFailure['reason'], message: string): HoldingsFailure => ({ ok: false, reason, message })

// ---- currency model ---------------------------------------------------------
// The denominations a ruleset offers, with their labels. Declared by the
// active package's own authoring layer (content-rules): D&D 2024 declares ONE
// flat denomination, the copper base unit, and no conversion table. Nothing is
// converted here; `format` is the presentation layer's existing display of
// that amount. A ruleset that declares none returns an empty list.
// `units` are the whole-number multiples of the stored base denomination the ruleset presents it
// in (largest first, the last one has factor 1). Nothing here is stored: a balance is ONE number.
export type CurrencyUnit = { unit: string, label: string, factor: number }
export type CurrencyDenomination = { id: string, label: string, unit: string, units: readonly CurrencyUnit[], format: (amount: number) => string }

export function currencyDenominationsForSystem(systemKey: string | null | undefined): CurrencyDenomination[] {
  if (String(systemKey || 'dnd5e') !== 'dnd5e') return []
  return [{
    id: DND5E_2024_CURRENCY_DENOMINATION,
    label: 'Copper pieces',
    unit: 'cp',
    units: DND5E_2024_CURRENCY_UNITS,
    format: formatDnd5eCopperAmount
  }]
}

// A stored base amount as the ruleset's display units, largest first, zeros included
// ("2 gp, 0 sp, 5 cp"). Exact integer division: the parts always sum back to `total`.
export function breakdownCurrency(units: readonly CurrencyUnit[], total: number): Array<CurrencyUnit & { amount: number }> {
  let rest = Number.isSafeInteger(total) && total > 0 ? total : 0
  return units.map((unit) => {
    const amount = Math.floor(rest / unit.factor)
    rest -= amount * unit.factor
    return { ...unit, amount }
  })
}

// "200 gp" typed into a grant/trade -> the exact stored base total. No unit means the base unit.
export function currencyUnitsToBase(denomination: CurrencyDenomination, unit: string | undefined, amount: number): HoldingsResult<number> {
  const chosen = denomination.units.find(candidate => candidate.unit === (unit || denomination.unit))
  if (!chosen) return fail('invalid', 'That currency unit is not part of this ruleset.')
  if (!Number.isSafeInteger(amount) || amount < 1) return fail('invalid', 'Amount must be a whole number of at least 1.')
  const total = amount * chosen.factor
  if (!Number.isSafeInteger(total)) return fail('overflow', 'That amount is too large.')
  return { ok: true, value: total }
}

// ---- items ------------------------------------------------------------------

function sameIdentity(a: StoredInventoryItem, b: { ref?: InventoryItemRef, name?: string }): boolean {
  if (a.ref && b.ref) return a.ref.packageId === b.ref.packageId && a.ref.slug === b.ref.slug
  if (!a.ref && !b.ref) return (a.name ?? '').trim().toLowerCase() === (b.name ?? '').trim().toLowerCase() && Boolean(b.name?.trim())
  return false
}

export type ItemDelivery = { ref?: InventoryItemRef, name?: string, quantity: number, notes?: string }

// Adds items to a character. They join an existing carried, unequipped,
// unattuned, uncontained stack of the same identity (so a second grant of
// torches is one stack), otherwise they are a new instance. Equipped or
// attuned stacks are never merged into: what a character wears does not change
// because someone gave them more.
export function receiveItems(inventory: StoredInventory, delivery: ItemDelivery): HoldingsResult<StoredInventory> {
  const quantity = Math.floor(Number(delivery.quantity))
  const name = typeof delivery.name === 'string' ? delivery.name.trim() : ''
  if (!Number.isFinite(quantity) || quantity < MIN_ITEM_QUANTITY) return fail('invalid', 'Quantity must be a whole number of at least 1.')
  if (!delivery.ref && !name) return fail('invalid', 'An item needs a catalogue reference or a name.')

  const identity = { ref: delivery.ref, name }
  const stack = inventory.items.find(item => !item.equipped && !item.attuned && !item.container && sameIdentity(item, identity))

  if (stack) {
    if (stack.quantity + quantity > MAX_ITEM_QUANTITY) return fail('overflow', `A stack holds at most ${MAX_ITEM_QUANTITY}.`)
    return { ok: true, value: { items: inventory.items.map(item => item.instanceId === stack.instanceId ? { ...item, quantity: item.quantity + quantity } : item) } }
  }
  if (quantity > MAX_ITEM_QUANTITY) return fail('overflow', `A stack holds at most ${MAX_ITEM_QUANTITY}.`)

  const notes = typeof delivery.notes === 'string' ? delivery.notes.trim() : ''
  const added: StoredInventoryItem = {
    instanceId: nextInstanceId(inventory.items),
    ...(delivery.ref ? { ref: { packageId: delivery.ref.packageId, slug: delivery.ref.slug } } : { name }),
    quantity,
    equipped: false,
    attuned: false,
    ...(notes ? { notes } : {})
  }
  return { ok: true, value: { items: [...inventory.items, added] } }
}

// Takes `quantity` from one stack, for a trade. An equipped or attuned item
// cannot be given away (the existing transfer rule: unequip it first), and the
// stack must hold enough right now -- checked again at commit, never trusted
// from when the offer was made.
export function takeItems(inventory: StoredInventory, instanceId: string, quantity: number): HoldingsResult<{ inventory: StoredInventory, item: StoredInventoryItem }> {
  const wanted = Math.floor(Number(quantity))
  if (!Number.isFinite(wanted) || wanted < MIN_ITEM_QUANTITY) return fail('invalid', 'Quantity must be a whole number of at least 1.')
  const item = inventory.items.find(candidate => candidate.instanceId === instanceId)
  if (!item) return fail('missing', 'The giver no longer has this item.')
  if (item.equipped || item.attuned) return fail('equipped', 'Unequip this item before giving it away.')
  if (wanted > item.quantity) return fail('insufficient', `Only ${item.quantity} available.`)
  const items = wanted === item.quantity
    ? inventory.items.filter(candidate => candidate.instanceId !== instanceId)
    : inventory.items.map(candidate => candidate.instanceId === instanceId ? { ...candidate, quantity: candidate.quantity - wanted } : candidate)
  return { ok: true, value: { inventory: { items }, item } }
}

// ---- currency ---------------------------------------------------------------

export function receiveCurrency(currency: StoredCharacterCurrency, denominationId: string, amount: number): HoldingsResult<StoredCharacterCurrency> {
  const whole = Math.floor(Number(amount))
  if (!denominationId.trim()) return fail('invalid', 'A denomination is required.')
  if (!Number.isFinite(whole) || whole < 1) return fail('invalid', 'Amount must be a whole number of at least 1.')
  const next = clampAmount((currency.amounts[denominationId] ?? 0) + whole)
  if (next > Number.MAX_SAFE_INTEGER / 2) return fail('overflow', 'That amount is too large.')
  return { ok: true, value: { amounts: { ...currency.amounts, [denominationId]: next } } }
}

export function spendCurrency(currency: StoredCharacterCurrency, denominationId: string, amount: number): HoldingsResult<StoredCharacterCurrency> {
  const whole = Math.floor(Number(amount))
  if (!denominationId.trim()) return fail('invalid', 'A denomination is required.')
  if (!Number.isFinite(whole) || whole < 1) return fail('invalid', 'Amount must be a whole number of at least 1.')
  const have = currency.amounts[denominationId] ?? 0
  if (whole > have) return fail('insufficient', `Only ${have} available.`)
  const amounts = { ...currency.amounts }
  if (have - whole === 0) Reflect.deleteProperty(amounts, denominationId)
  else amounts[denominationId] = have - whole
  return { ok: true, value: { amounts } }
}
