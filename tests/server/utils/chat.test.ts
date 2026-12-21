/* eslint-disable @typescript-eslint/no-explicit-any -- the in-memory Directus is deliberately loose */
// World Chat audience rules, retry, unread and paging, run through the real
// service and store against an in-memory Directus.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>
let db: Record<string, Row[]> = {}
let placements: Row[] = []

function matches(row: Row, filter: any): boolean {
  if (!filter) return true
  return Object.entries(filter).every(([field, rule]: [string, any]) => {
    if (field === '_and') return rule.every((part: any) => matches(row, part))
    const [op, value] = Object.entries(rule)[0] as [string, any]
    const actual = row[field]
    if (op === '_eq') return actual === value
    if (op === '_in') return value.includes(actual)
    if (op === '_nin') return !value.includes(actual)
    if (op === '_gt') return actual > value
    if (op === '_lt') return actual < value
    if (op === '_starts_with') return String(actual).startsWith(value)
    if (op === '_contains') return String(actual).includes(value)
    throw new Error(`unsupported ${op}`)
  })
}

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: async (path: string, options: any = {}) => {
    const [, , collection, id] = path.split('/') as [string, string, string, string?]
    const rows = db[collection] ??= []
    const query = options.query ?? {}
    if (options.method === 'POST') {
      const unique = ['dedupe_key', 'read_key', 'guest_key'].find(key => options.body[key] !== undefined)
      if (unique && rows.some(row => row[unique] === options.body[unique])) throw new Error('RECORD_NOT_UNIQUE')
      rows.push({ ...options.body })
      return { data: { ...options.body } }
    }
    if (options.method === 'PATCH') {
      Object.assign(rows.find(row => row.id === id)!, options.body)
      return { data: {} }
    }
    if (options.method === 'DELETE') {
      db[collection] = rows.filter(row => row.id !== id)
      return {}
    }
    let found = rows.filter(row => matches(row, query.filter))
    if (query.groupBy) return { data: [...new Set(found.map(row => row[query.groupBy]))].map(value => ({ [query.groupBy]: value })) }
    if (query.aggregate) return { data: [{ count: String(found.length) }] }
    if (query.sort === '-seq') found = [...found].sort((a, b) => b.seq - a.seq)
    return { data: query.limit > 0 ? found.slice(0, query.limit) : found }
  }
}))

vi.mock('../../../server/utils/character-campaign-placement-atomic', () => ({
  readActivePlacementsForPartyAtomic: async (partyId: string) => placements.filter(row => row.party_id === partyId)
}))

vi.mock('../../../server/utils/campaigns', () => ({
  listCampaignsForWorld: async (worldId: string) => (db.campaigns ?? []).filter(row => row.worldId === worldId),
  listCampaignMembers: async (campaignId: string) => (db.campaign_members ?? []).filter(row => row.campaignId === campaignId),
  listActiveCampaignMembershipsForAccount: async (_: string, accountId: string) =>
    (db.campaign_members ?? []).filter(row => row.accountId === accountId && row.status === 'active')
}))

vi.mock('../../../server/utils/parties', () => ({
  listPartiesForCampaign: async (_: string, campaignId: string) => (db.parties ?? []).filter(row => row.campaignId === campaignId)
}))

vi.mock('../../../server/utils/world-memberships', () => ({
  resolveDisplayNames: async (ids: string[]) => new Map(ids.map(id => [id, id.toUpperCase()]))
}))

const chat = await import('../../../server/utils/chat')
const bridge = await import('../../../server/utils/chat-realtime-bridge')

const as = (accountId: string) => ({ worldId: '1', viewer: { accountId, accountKeys: [accountId] } })
let counter = 0
const send = (who: string, conversation: string, body = 'hi', clientMessageId = `client-${++counter}`) =>
  chat.sendChatMessage(as(who), { conversation, body, clientMessageId, senderAccountId: who })
const read = (who: string, conversation: string) => chat.getChatMessages(as(who), { conversation })
const keys = async (who: string) => (await chat.getChatOverview(as(who))).conversations.map(item => item.key).sort()

const TABLE = 'table:c1'
const PARTY = 'party:p1'
const DM = 'direct:1:gm:yani'

beforeEach(() => {
  db = {
    world_memberships: [
      ['gm', 'owner'], ['ana', 'player'], ['yani', 'player'], ['bo', 'player'], ['eve', 'observer']
    ].map(([account_id, role]) => ({ world_id: 1, account_id, role })),
    campaigns: [{ id: 'c1', worldId: '1', name: 'Emberfall', status: 'active' }],
    campaign_members: ['ana', 'yani', 'bo'].map(accountId => ({ campaignId: 'c1', accountId, status: 'active' })),
    parties: [{ id: 'p1', campaignId: 'c1', name: 'Lanterns', status: 'active' }],
    entities: [
      { id: 10, world_id: 1, entity_type: 'pc', owner_account_id: 'ana' },
      { id: 11, world_id: 1, entity_type: 'pc', owner_account_id: 'yani' }
    ]
  }
  placements = [10, 11].map(entity_id => ({ entity_id, party_id: 'p1', campaign_id: 'c1', world_id: 1 }))
  db.eldra_accounts = ['gm', 'ana', 'yani', 'bo', 'eve'].map(id => ({ id, display_name: id }))
  db.eldra_identity_links = []
})

describe('audiences', () => {
  it('lists only what each Account participates in', async () => {
    expect(await keys('gm')).toEqual([TABLE])
    expect(await keys('ana')).toEqual([PARTY, TABLE])
    expect(await keys('bo')).toEqual([TABLE])
    expect(await keys('eve')).toEqual([])
  })

  it('gives the GM no Party or private access by role', async () => {
    await send('yani', PARTY)
    await send('ana', 'direct:1:ana:yani')
    for (const key of [PARTY, 'direct:1:ana:yani']) {
      await expect(read('gm', key)).rejects.toMatchObject({ statusCode: 404 })
      await expect(send('gm', key)).rejects.toMatchObject({ statusCode: 404 })
    }
  })

  it('refuses an unreadable and a nonexistent conversation identically', async () => {
    await send('gm', DM)
    const denied = await read('ana', DM).catch(error => error)
    const missing = await read('ana', 'table:nope').catch(error => error)
    expect([denied.statusCode, denied.statusMessage]).toEqual([missing.statusCode, missing.statusMessage])
    expect(JSON.stringify(await chat.getChatOverview(as('ana')))).not.toContain(DM)
  })

  it('removes history when ownership, placement or membership changes', async () => {
    await send('yani', PARTY)
    await send('yani', TABLE)
    await send('gm', DM)

    db.entities![1]!.owner_account_id = 'bo'
    await expect(read('yani', PARTY)).rejects.toMatchObject({ statusCode: 404 })
    await expect(read('bo', PARTY)).resolves.toBeTruthy()

    placements = placements.filter(row => row.entity_id !== 10)
    await expect(read('ana', PARTY)).rejects.toMatchObject({ statusCode: 404 })

    db.campaign_members![1]!.status = 'removed'
    await expect(read('yani', TABLE)).rejects.toMatchObject({ statusCode: 404 })

    db.world_memberships = db.world_memberships!.filter(row => row.account_id !== 'yani')
    await expect(read('gm', DM)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('lets an owner-participant invite the GM, and drops invitees with the last owner', async () => {
    await send('yani', PARTY, 'plan')
    await expect(chat.changePartyGuest(as('gm'), { conversation: PARTY, accountId: 'gm' }, 'add'))
      .rejects.toMatchObject({ statusCode: 404 })
    await chat.changePartyGuest(as('yani'), { conversation: PARTY, accountId: 'gm' }, 'add')
    expect((await read('gm', PARTY)).messages.map(item => item.body)).toEqual(['plan'])
    await expect(chat.changePartyGuest(as('gm'), { conversation: PARTY, accountId: 'bo' }, 'add'))
      .rejects.toMatchObject({ statusCode: 403 })

    placements = []
    await expect(read('gm', PARTY)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('Party invitations', () => {
  const invite = (accountId: string) => chat.changePartyGuest(as('yani'), { conversation: PARTY, accountId }, 'add')
  const participants = async (who: string) => (await chat.getChatOverview(as(who))).conversations.find(item => item.key === PARTY)!.participants

  it('takes history, sending and delivery from a guest removed from the World', async () => {
    await send('yani', PARTY, 'plan')
    await invite('bo')
    const heard: unknown[] = []
    const stop = bridge.registerChatClient({ worldId: '1', accountKeys: ['bo'], send: payload => heard.push(payload) })
    await send('yani', PARTY)
    expect(heard).toHaveLength(1)

    db.world_memberships = db.world_memberships!.filter(row => row.account_id !== 'bo')
    await expect(read('bo', PARTY)).rejects.toMatchObject({ statusCode: 404 })
    await expect(send('bo', PARTY)).rejects.toMatchObject({ statusCode: 404 })
    await send('yani', PARTY)
    expect(heard).toHaveLength(1)
    stop()
  })

  it('keeps a dormant invitation visible to owner-participants only, and removable', async () => {
    await invite('bo')
    await invite('gm')
    db.campaign_members![2]!.status = 'removed'

    expect((await participants('yani')).find(item => item.accountId === 'bo')).toMatchObject({ suspended: true })
    expect((await participants('gm')).map(item => item.accountId).sort()).toEqual(['ana', 'gm', 'yani'])

    await chat.changePartyGuest(as('yani'), { conversation: PARTY, accountId: 'bo' }, 'remove')
    db.campaign_members![2]!.status = 'active'
    await expect(read('bo', PARTY)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('survives the inviter leaving the Party while another owner remains', async () => {
    await invite('bo')
    placements = placements.filter(row => row.entity_id !== 11)
    await expect(read('yani', PARTY)).rejects.toMatchObject({ statusCode: 404 })
    await expect(read('bo', PARTY)).resolves.toBeTruthy()
  })

  it('lets a guest remove themselves', async () => {
    await invite('bo')
    await chat.changePartyGuest(as('bo'), { conversation: PARTY, accountId: 'bo' }, 'remove')
    await expect(read('bo', PARTY)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('delivery', () => {
  it('nudges only the current audience, with no content', async () => {
    const heard: Record<string, unknown[]> = { gm: [], ana: [], yani: [], bo: [] }
    const stop = Object.keys(heard).map(id => bridge.registerChatClient({ worldId: '1', accountKeys: [id], send: payload => heard[id]!.push(payload) }))

    await send('gm', DM, 'secret')
    expect(heard.gm).toEqual([{ type: 'chat', conversation: DM }])
    expect(heard.yani).toEqual(heard.gm)
    expect(heard.ana).toEqual([])
    expect(heard.bo).toEqual([])

    // Subscribed while eligible, no longer eligible at delivery.
    db.campaign_members![1]!.status = 'removed'
    heard.yani!.length = 0
    await send('ana', TABLE)
    expect(heard.yani).toEqual([])
    stop.forEach(unregister => unregister())
  })
})

describe('reliability', () => {
  it('saves a retried message once', async () => {
    const first = await send('ana', TABLE, 'once', 'retry-0001')
    const second = await send('ana', TABLE, 'once', 'retry-0001')
    expect(second.message.id).toBe(first.message.id)
    expect(db.eldra_chat_messages).toHaveLength(1)
  })

  it('refuses to send as an Account other than the session', async () => {
    await expect(chat.sendChatMessage(as('ana'), { conversation: TABLE, body: 'x', clientMessageId: 'client-0000', senderAccountId: 'yani' }))
      .rejects.toMatchObject({ statusCode: 409 })
  })

  it('counts others\' messages as unread until viewed, and never past what exists', async () => {
    await send('ana', TABLE)
    await send('ana', TABLE)
    const unread = async () => (await chat.getChatOverview(as('yani'))).conversations.find(item => item.key === TABLE)!.unread
    expect(await unread()).toBe(2)
    await chat.markChatRead(as('yani'), { conversation: TABLE, seq: Number.MAX_SAFE_INTEGER })
    expect(await unread()).toBe(0)
    await send('ana', TABLE)
    expect(await unread()).toBe(1)
  })

  it('pages history without gaps or duplicates', async () => {
    for (let i = 0; i < 90; i += 1) await send('ana', TABLE, `m${i}`)
    let page = await read('yani', TABLE)
    const all = [...page.messages]
    while (page.hasMore) {
      page = await chat.getChatMessages(as('yani'), { conversation: TABLE, before: page.messages[0]!.seq })
      all.unshift(...page.messages)
    }
    expect(all.map(item => item.body)).toEqual(Array.from({ length: 90 }, (_, i) => `m${i}`))
  })
})

// The production shape: an Admin whose membership row predates Accounts and is
// keyed by their Directus user id, beside Players keyed by Account id.
describe('a member stored under a legacy Directus user id', () => {
  const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000001'
  const LEGACY = 'dddddddd-0000-4000-8000-000000000001'
  const key = `direct:1:${ADMIN}:yani`
  const legacyKey = `direct:1:${LEGACY}:yani`
  const admin = { worldId: '1', viewer: { accountId: ADMIN, accountKeys: [ADMIN, LEGACY] } }
  const fromAdmin = (body: string) => chat.sendChatMessage(admin, { conversation: key, body, clientMessageId: `admin-${++counter}`, senderAccountId: ADMIN })
  const overviewOf = (context: typeof admin) => chat.getChatOverview(context)
  const directKeys = async (context: typeof admin) => (await overviewOf(context)).conversations.filter(item => item.kind === 'direct').map(item => item.key)

  beforeEach(() => {
    db.world_memberships![0]!.account_id = LEGACY
    db.eldra_accounts!.push({ id: ADMIN, display_name: 'Admin' })
    db.eldra_identity_links!.push({ account_id: ADMIN, provider: 'directus', provider_subject: LEGACY, identity_key: `directus|${LEGACY}` })
  })

  it('gives both sides of a private conversation the same key and history', async () => {
    await fromAdmin('hello yani')
    await send('yani', key, 'hello back')
    for (const context of [admin, as('yani')]) {
      expect(await directKeys(context)).toEqual([key])
      expect((await chat.getChatMessages(context, { conversation: key })).messages.map(item => item.body)).toEqual(['hello yani', 'hello back'])
    }
  })

  it('offers Players the Admin\'s Account, not the legacy id', async () => {
    expect((await overviewOf(as('yani'))).people.map(person => person.accountId)).toContain(ADMIN)
    expect((await overviewOf(as('yani'))).people.map(person => person.accountId)).not.toContain(LEGACY)
  })

  it('still shows messages already saved under the legacy id, once, as unread', async () => {
    db.eldra_chat_messages = [{ id: 'old', world_id: 1, conversation_key: legacyKey, sender_account_id: 'yani', body: 'sent before the fix', seq: 1, sent_at: '', dedupe_key: 'old' }]
    for (const context of [admin, as('yani')]) {
      expect(await directKeys(context)).toEqual([key])
      expect((await chat.getChatMessages(context, { conversation: key })).messages).toMatchObject([{ body: 'sent before the fix', conversation: key }])
    }
    expect((await overviewOf(admin)).conversations.find(item => item.key === key)!.unread).toBe(1)
    await chat.markChatRead(admin, { conversation: key, seq: 1 })
    expect((await overviewOf(admin)).conversations.find(item => item.key === key)!.unread).toBe(0)
  })

  it('nudges both participants and nobody else', async () => {
    const got: string[] = []
    const stop = [[ADMIN, admin.viewer.accountKeys], ['yani', ['yani']], ['ana', ['ana']]].map(([name, accountKeys]) =>
      bridge.registerChatClient({ worldId: '1', accountKeys: accountKeys as string[], send: () => got.push(name as string) }))
    await fromAdmin('ping')
    stop.forEach(unregister => unregister())
    expect(got.sort()).toEqual([ADMIN, 'yani'])
  })

  it('keeps a third Account out, under either id', async () => {
    await fromAdmin('private')
    for (const conversation of [key, legacyKey]) {
      await expect(read('ana', conversation)).rejects.toMatchObject({ statusCode: 404 })
    }
    expect(await keys('ana')).toEqual([PARTY, TABLE])
  })

  it('refuses a send to a member id that names no Account', async () => {
    db.world_memberships!.push({ world_id: 1, account_id: 'ghost', role: 'player' })
    await expect(send('yani', 'direct:1:ghost:yani')).rejects.toMatchObject({ statusCode: 404 })
    expect((await overviewOf(as('yani'))).people.map(person => person.accountId)).not.toContain('ghost')
  })
})
