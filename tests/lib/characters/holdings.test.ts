import { describe, expect, it } from 'vitest'
import { breakdownCurrency, currencyDenominationsForSystem, currencyUnitsToBase, receiveCurrency, receiveItems, spendCurrency, takeItems } from '../../../app/lib/characters/holdings'

const item = (over = {}) => ({ instanceId: 'item-1', name: 'Rope', quantity: 4, equipped: false, attuned: false, ...over })

describe('currency model', () => {
  it('comes from the ruleset: D&D declares one flat denomination, others none', () => {
    expect(currencyDenominationsForSystem('dnd5e').map(d => d.id)).toEqual(['currency:xphb.copper'])
    expect(currencyDenominationsForSystem('dnd5e')[0]!.format(1234)).toBe('12 gp 3 sp 4 cp')
    expect(currencyDenominationsForSystem('fate')).toEqual([])
  })
})

describe('receiveItems', () => {
  it('keeps catalogue identity and never merges into an equipped stack', () => {
    const inventory = { items: [item({ ref: { packageId: 'p', slug: 's' }, name: undefined, equipped: true })] }
    const result = receiveItems(inventory, { ref: { packageId: 'p', slug: 's' }, quantity: 2 })
    expect(result.ok && result.value.items.map(i => [i.instanceId, i.quantity, i.equipped])).toEqual([['item-1', 4, true], ['item-2', 2, false]])
  })
  it('rejects zero, fractional and overflowing quantities', () => {
    expect(receiveItems({ items: [] }, { name: 'x', quantity: 0 }).ok).toBe(false)
    expect(receiveItems({ items: [item({ quantity: 9999 })] }, { name: 'Rope', quantity: 1 })).toMatchObject({ ok: false, reason: 'overflow' })
  })
})

describe('takeItems', () => {
  it('refuses equipped items and more than is held, removes an emptied stack', () => {
    expect(takeItems({ items: [item({ equipped: true })] }, 'item-1', 1)).toMatchObject({ ok: false, reason: 'equipped' })
    expect(takeItems({ items: [item()] }, 'item-1', 5)).toMatchObject({ ok: false, reason: 'insufficient' })
    expect(takeItems({ items: [item()] }, 'item-9', 1)).toMatchObject({ ok: false, reason: 'missing' })
    const all = takeItems({ items: [item()] }, 'item-1', 4)
    expect(all.ok && all.value.inventory.items).toEqual([])
  })
})

describe('currency', () => {
  it('spend refuses overdrafts and drops an emptied denomination', () => {
    expect(spendCurrency({ amounts: { c: 5 } }, 'c', 6)).toMatchObject({ ok: false, reason: 'insufficient' })
    const spent = spendCurrency({ amounts: { c: 5 } }, 'c', 5)
    expect(spent.ok && spent.value.amounts).toEqual({})
    const gained = receiveCurrency({ amounts: { c: 5 } }, 'c', 7)
    expect(gained.ok && gained.value.amounts).toEqual({ c: 12 })
  })
})

describe('currency display units (one stored total, exact integer conversion)', () => {
  const copper = currencyDenominationsForSystem('dnd5e')[0]!

  it('declares gp/sp/cp from the package, largest first', () => {
    expect(copper.units.map(unit => [unit.unit, unit.label, unit.factor])).toEqual([['gp', 'Gold', 100], ['sp', 'Silver', 10], ['cp', 'Copper', 1]])
  })

  it('breaks a stored total into units, zeros included, always summing back', () => {
    expect(breakdownCurrency(copper.units, 20500).map(part => part.amount)).toEqual([205, 0, 0])
    expect(breakdownCurrency(copper.units, 1234).map(part => part.amount)).toEqual([12, 3, 4])
    expect(breakdownCurrency(copper.units, 0).map(part => part.amount)).toEqual([0, 0, 0])
    for (const total of [1, 9, 10, 99, 100, 101, 987654]) {
      expect(breakdownCurrency(copper.units, total).reduce((sum, part) => sum + part.amount * part.factor, 0)).toBe(total)
    }
  })

  it('turns "200 gp" into the exact stored total and rejects bad input', () => {
    expect(currencyUnitsToBase(copper, 'gp', 200)).toEqual({ ok: true, value: 20000 })
    expect(currencyUnitsToBase(copper, 'sp', 3)).toEqual({ ok: true, value: 30 })
    expect(currencyUnitsToBase(copper, undefined, 7)).toEqual({ ok: true, value: 7 })
    expect(currencyUnitsToBase(copper, 'pp', 1)).toMatchObject({ ok: false, reason: 'invalid' })
    expect(currencyUnitsToBase(copper, 'gp', 0)).toMatchObject({ ok: false })
    expect(currencyUnitsToBase(copper, 'gp', 1.5)).toMatchObject({ ok: false })
    expect(currencyUnitsToBase(copper, 'gp', Number.MAX_SAFE_INTEGER)).toMatchObject({ ok: false, reason: 'overflow' })
  })

  it('a granted amount is credited to the one canonical balance, never to a separate gp balance', () => {
    const base = currencyUnitsToBase(copper, 'gp', 200)
    const credited = base.ok ? receiveCurrency({ amounts: { [copper.id]: 500 } }, copper.id, base.value) : null
    expect(credited?.ok && credited.value.amounts).toEqual({ [copper.id]: 20500 })
  })
})
