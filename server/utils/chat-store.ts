// World Chat -- persistence adapter. Everything that knows the storage shape
// lives here; server/utils/chat.ts and the public API do not.
//
// Writes go through the Directus items API (never raw SQL) so Directus's
// response cache is purged and the next read sees them. Uniqueness is one
// canonical single-column key per fact, the same approach eldra-accounts.ts
// takes. Schema: scripts/directus/create-chat-schema.mjs.
import { createHash, randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { directusServiceRequest } from './directus'
import type { DirectusRow } from './directus-row'

const MESSAGES = '/items/eldra_chat_messages'
const READS = '/items/eldra_chat_reads'
const GUESTS = '/items/eldra_chat_party_guests'
const MESSAGE_FIELDS = 'id,world_id,conversation_key,sender_account_id,body,seq,sent_at'

export type StoredChatMessage = {
  id: string
  conversation: string
  senderAccountId: string
  body: string
  seq: number
  sentAt: string
}

function normalizeMessage(row: DirectusRow): StoredChatMessage {
  return {
    id: String(row.id),
    conversation: String(row.conversation_key),
    senderAccountId: String(row.sender_account_id),
    body: String(row.body ?? ''),
    seq: Number(row.seq),
    sentAt: String(row.sent_at ?? '')
  }
}

// Every request goes through here: a storage failure is reported without the
// request's own query or body, which carry private conversation content.
type StoreOptions = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE', query?: Record<string, unknown>, body?: Record<string, unknown> }
type StoreFailure = {
  statusCode?: number
  response?: { status?: number }
  data?: { errors?: { extensions?: { code?: string } }[] }
}

async function store<T = { data?: DirectusRow[] }>(path: string, options: StoreOptions): Promise<T> {
  try {
    return await directusServiceRequest(path, options) as T
  } catch (failure) {
    const error = failure as StoreFailure
    const status = Number(error?.statusCode ?? error?.response?.status ?? 0)
    const code = error?.data?.errors?.[0]?.extensions?.code
    // A unique-key collision is the expected outcome of a racing retry.
    if (code !== 'RECORD_NOT_UNIQUE') {
      console.error(`[chat] storage request failed: ${options.method} ${path.split('?')[0]} status=${status} code=${code ?? 'unknown'}`)
    }
    throw createError({ statusCode: 503, statusMessage: 'Chat is unavailable right now' })
  }
}

// Monotonic within this process. Time-based rather than a database counter
// so a cursor never reveals how much traffic other conversations carry.
let lastSeq = 0
function nextSeq(): number {
  lastSeq = Math.max(Date.now() * 1000, lastSeq + 1)
  return lastSeq
}

function dedupeKey(senderAccountId: string, conversation: string, clientMessageId: string): string {
  return createHash('sha256').update(`${senderAccountId}|${conversation}|${clientMessageId}`).digest('hex')
}

async function findByDedupeKey(key: string): Promise<StoredChatMessage | null> {
  const res = await store(MESSAGES, {
    method: 'GET',
    query: { filter: { dedupe_key: { _eq: key } }, limit: 1, fields: MESSAGE_FIELDS }
  })
  return res?.data?.[0] ? normalizeMessage(res.data[0]) : null
}

// Idempotent per (sender, conversation, clientMessageId): a retry returns
// the message already saved.
export async function insertMessage(input: {
  worldId: string
  conversation: string
  senderAccountId: string
  body: string
  clientMessageId: string
}): Promise<{ message: StoredChatMessage, created: boolean }> {
  const key = dedupeKey(input.senderAccountId, input.conversation, input.clientMessageId)
  const existing = await findByDedupeKey(key)
  if (existing) return { message: existing, created: false }

  try {
    const res = await store<{ data: DirectusRow }>(MESSAGES, {
      method: 'POST',
      query: { fields: MESSAGE_FIELDS },
      body: {
        id: randomUUID(),
        world_id: Number(input.worldId),
        conversation_key: input.conversation,
        sender_account_id: input.senderAccountId,
        body: input.body,
        seq: nextSeq(),
        sent_at: new Date().toISOString(),
        dedupe_key: key
      }
    })
    return { message: normalizeMessage(res.data), created: true }
  } catch (error) {
    // Two copies of one retry racing: the unique key lets only one in.
    const winner = await findByDedupeKey(key)
    if (winner) return { message: winner, created: false }
    throw error
  }
}

// Newest first from the database, returned oldest first.
export async function readMessages(conversation: readonly string[], options: { before?: number, limit: number }) {
  const filter = {
    _and: [
      { conversation_key: { _in: [...conversation] } },
      ...(options.before ? [{ seq: { _lt: options.before } }] : [])
    ]
  }
  const res = await store(MESSAGES, {
    method: 'GET',
    query: { filter, sort: '-seq', limit: options.limit + 1, fields: MESSAGE_FIELDS }
  })
  const rows = (res?.data ?? []).map(normalizeMessage) as StoredChatMessage[]
  return { messages: rows.slice(0, options.limit).reverse(), hasMore: rows.length > options.limit }
}

export async function latestSeq(conversation: readonly string[]): Promise<number> {
  const { messages } = await readMessages(conversation, { limit: 1 })
  return messages[0]?.seq ?? 0
}

export async function countUnread(conversation: readonly string[], after: number, viewerKeys: readonly string[]): Promise<number> {
  const res = await store(MESSAGES, {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { conversation_key: { _in: [...conversation] } },
          { seq: { _gt: after } },
          { sender_account_id: { _nin: [...viewerKeys] } }
        ]
      },
      aggregate: { count: '*' }
    }
  })
  return Number(res?.data?.[0]?.count ?? 0)
}

// The private conversations in this World that have at least one message and
// name this Account.
export async function listDirectKeys(worldId: string, accountId: string): Promise<string[]> {
  const res = await store(MESSAGES, {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { world_id: { _eq: Number(worldId) } },
          { conversation_key: { _starts_with: `direct:${worldId}:` } },
          { conversation_key: { _contains: accountId } }
        ]
      },
      groupBy: 'conversation_key',
      aggregate: { count: '*' },
      limit: -1
    }
  })
  return (res?.data ?? []).map(row => String(row.conversation_key))
}

function readKey(accountId: string, conversation: string): string {
  return `${accountId}|${conversation}`
}

export async function readPositions(worldId: string, accountId: string): Promise<Map<string, number>> {
  const res = await store(READS, {
    method: 'GET',
    query: {
      filter: { _and: [{ world_id: { _eq: Number(worldId) } }, { account_id: { _eq: accountId } }] },
      limit: -1,
      fields: 'conversation_key,last_read_seq'
    }
  })
  return new Map((res?.data ?? []).map(row => [String(row.conversation_key), Number(row.last_read_seq)] as const))
}

async function findRead(key: string) {
  const res = await store(READS, {
    method: 'GET',
    query: { filter: { read_key: { _eq: key } }, limit: 1, fields: 'id,last_read_seq' }
  })
  return res?.data?.[0] ?? null
}

// Only ever moves forward.
export async function saveReadPosition(worldId: string, accountId: string, conversation: string, seq: number): Promise<void> {
  const key = readKey(accountId, conversation)
  let row = await findRead(key)
  if (!row) {
    try {
      await store(READS, {
        method: 'POST',
        body: { id: randomUUID(), read_key: key, world_id: Number(worldId), account_id: accountId, conversation_key: conversation, last_read_seq: seq }
      })
      return
    } catch (error) {
      row = await findRead(key)
      if (!row) throw error
    }
  }
  if (Number(row.last_read_seq) >= seq) return
  await store(`${READS}/${row.id}`, { method: 'PATCH', body: { last_read_seq: seq } })
}

export async function listPartyGuests(conversation: string): Promise<string[]> {
  const res = await store(GUESTS, {
    method: 'GET',
    query: { filter: { conversation_key: { _eq: conversation } }, limit: -1, fields: 'account_id' }
  })
  return (res?.data ?? []).map(row => String(row.account_id))
}

async function findGuest(conversation: string, accountId: string) {
  const res = await store(GUESTS, {
    method: 'GET',
    query: { filter: { guest_key: { _eq: `${conversation}|${accountId}` } }, limit: 1, fields: 'id' }
  })
  return res?.data?.[0] ?? null
}

export async function addPartyGuest(worldId: string, conversation: string, accountId: string, addedBy: string): Promise<void> {
  if (await findGuest(conversation, accountId)) return
  try {
    await store(GUESTS, {
      method: 'POST',
      body: {
        id: randomUUID(),
        guest_key: `${conversation}|${accountId}`,
        world_id: Number(worldId),
        conversation_key: conversation,
        account_id: accountId,
        added_by_account_id: addedBy,
        added_at: new Date().toISOString()
      }
    })
  } catch (error) {
    if (!await findGuest(conversation, accountId)) throw error
  }
}

export async function removePartyGuest(conversation: string, accountId: string): Promise<void> {
  const row = await findGuest(conversation, accountId)
  if (row) await store(`${GUESTS}/${row.id}`, { method: 'DELETE' })
}
