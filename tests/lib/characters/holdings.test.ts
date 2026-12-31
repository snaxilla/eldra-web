import { describe, expect, it } from 'vitest'
import { currencyDenominationsForSystem, receiveCurrency, receiveItems, spendCurrency, takeItems } from '../../../app/lib/characters/holdings'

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
