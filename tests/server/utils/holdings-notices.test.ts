/* eslint-disable import/first -- vi.mock must precede the imports it replaces */
// Delivery rules for private reward notices: addressed to the CURRENT owner only,
// nothing for the grantor, nothing for uncommitted/other-kind rows, and a failure
// to deliver never throws into the grant.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ledger = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }))
const entity = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }))
const sent = vi.hoisted(() => ({ calls: [] as Array<{ worldId: string, audience: string[], id: number }>, fail: false }))

vi.mock('../../../server/utils/character-holdings-atomic', () => ({
  readV2Ledger: async (_world: string, input: { id: number }) => ledger.rows.filter(row => row.id === input.id)
}))
vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: async () => ({ data: entity.current ? [entity.current] : [] })
}))
vi.mock('../../../server/utils/chat-realtime-bridge', () => ({
  notifyNoticeAccounts: (worldId: string, audience: Set<string>, id: number) => {
    if (sent.fail) throw new Error('bridge down')
    sent.calls.push({ worldId, audience: [...audience], id })
  }
}))
vi.mock('../../../server/utils/world-memberships', () => ({
  resolveDisplayNames: async (ids: string[]) => new Map(ids.map(id => [id, id === 'gm-1' ? 'Sam (GM)' : id]))
}))

import { announceV2Grant, readGrantNotice } from '../../../server/utils/holdings-notices'

const currencyRow = { id: 5, world_id: 1, target_entity_id: 11, status: 'granted', ledger_model: 'v2', item_name: 'Gold', quantity: 20000, item_snapshot: { kind: 'currency', denominationId: 'currency:xphb.copper', unit: 'gp', unitAmount: 200, grantedByAccountId: 'gm-1' } }
const itemRow = { id: 6, world_id: 1, target_entity_id: 11, status: 'granted', ledger_model: 'v2', item_name: 'Potion of Healing', quantity: 2, item_snapshot: { kind: 'item', itemLabel: 'Potion of Healing', grantedByAccountId: 'gm-1' } }

beforeEach(() => {
  ledger.rows = [currencyRow, itemRow, { ...itemRow, id: 7, status: 'offered' }]
  entity.current = { id: 11, world_id: 1, title: 'Bobbert Jr', owner_account_id: 'player-1', system_key: 'dnd5e' }
  sent.calls = []
  sent.fail = false
})

describe('announceV2Grant', () => {
  it('addresses only the character\'s current owning Account', async () => {
    await announceV2Grant('1', 5, 'gm-1')
    expect(sent.calls).toEqual([{ worldId: '1', audience: ['player-1'], id: 5 }])
    // Ownership changed since: the NEW owner is addressed, not the old one.
    entity.current = { ...entity.current!, owner_account_id: 'player-2' }
    await announceV2Grant('1', 5, 'gm-1')
    expect(sent.calls[1]!.audience).toEqual(['player-2'])
  })

  it('tells nobody when the grantor owns the character, nothing is owned, or the row is not a committed grant', async () => {
    await announceV2Grant('1', 5, 'player-1')
    entity.current = { ...entity.current!, owner_account_id: null }
    await announceV2Grant('1', 5, 'gm-1')
    entity.current = { ...entity.current!, owner_account_id: 'player-1' }
    await announceV2Grant('1', 7, 'gm-1')
    await announceV2Grant('1', 999, 'gm-1')
    expect(sent.calls).toEqual([])
  })

  it('never throws into the grant when delivery fails', async () => {
    sent.fail = true
    await expect(announceV2Grant('1', 5, 'gm-1')).resolves.toBeUndefined()
  })
})

describe('readGrantNotice', () => {
  it('gives the owner the private message and an Open link', async () => {
    expect(await readGrantNotice('1', ['player-1'], 5)).toMatchObject({ id: 5, message: 'Sam (GM) granted Bobbert Jr 200 gp.', characterId: '11', openUrl: '/worlds/1/characters/11/sheet' })
    expect((await readGrantNotice('1', ['player-1'], 6))?.message).toBe('Sam (GM) granted Bobbert Jr 2 × Potion of Healing.')
  })

  it('is a 404-shaped null for any other Account, for a former owner, and for rows that are not grants', async () => {
    expect(await readGrantNotice('1', ['someone-else'], 5)).toBeNull()
    entity.current = { ...entity.current!, owner_account_id: 'player-2' }
    expect(await readGrantNotice('1', ['player-1'], 5)).toBeNull()
    expect(await readGrantNotice('1', ['player-2'], 7)).toBeNull()
    expect(await readGrantNotice('1', ['player-2'], 404)).toBeNull()
  })
})
