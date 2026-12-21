// World Chat -- the operations behind server/api/worlds/[id]/chat/**.
// Every operation resolves the conversation's live audience first
// (chat-access.ts). A conversation that does not exist and one the caller may
// not see are the same 404, so nothing can be probed for.
import { createError, getRouterParam, setResponseHeader, type H3Event } from 'h3'
import { requireCapability } from './authorization'
import { resolveDisplayNames } from './world-memberships'
import { isUuid, listLegacyDirectusUuidSubjectsForAccount } from './eldra-accounts'
import { createChatDirectory, viewerIn, type ChatViewer, type ResolvedConversation } from './chat-access'
import * as store from './chat-store'
import { notifyChatAccounts } from './chat-realtime-bridge'
import {
  CHAT_BODY_MAX_LENGTH,
  CHAT_PAGE_SIZE,
  isClientMessageId,
  normalizeChatBody,
  type ChatMessage,
  type ChatOverview
} from '../../app/lib/eldra/chat'

export type ChatRequestContext = { worldId: string, viewer: ChatViewer }

export function requireChatContext(event: H3Event): ChatRequestContext {
  const worldId = String(getRouterParam(event, 'id') || '')
  if (!/^\d+$/.test(worldId)) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world id' })
  }
  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.read', { kind: 'world', worldId })
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return {
    worldId,
    viewer: { accountId: principal.accountId, accountKeys: principal.accountLookupKeys }
  }
}

function notFound() {
  return createError({ statusCode: 404, statusMessage: 'Conversation not found' })
}

async function authorize({ worldId, viewer }: ChatRequestContext, key: unknown): Promise<ResolvedConversation> {
  const conversation = await createChatDirectory(worldId).resolve(key)
  if (!conversation || !viewerIn(conversation.audience, viewer)) throw notFound()
  return conversation
}

async function withSenderNames(messages: store.StoredChatMessage[]): Promise<ChatMessage[]> {
  const names = await resolveDisplayNames([...new Set(messages.map(message => message.senderAccountId))])
  return messages.map(message => ({ ...message, senderName: names.get(message.senderAccountId) || 'Former member' }))
}

export async function getChatOverview({ worldId, viewer }: ChatRequestContext): Promise<ChatOverview> {
  const directory = createChatDirectory(worldId)
  const conversations = await directory.campaignConversations(viewer)

  const directKeys = new Set<string>()
  for (const accountKey of viewer.accountKeys) {
    for (const stored of await store.listDirectKeys(worldId, accountKey)) {
      const key = await directory.canonicalDirectKey(stored)
      if (key) directKeys.add(key)
    }
  }
  for (const key of directKeys) {
    const conversation = await directory.resolve(key)
    if (conversation && viewerIn(conversation.audience, viewer)) conversations.push(conversation)
  }

  const { roles, accounts } = await directory.world()
  const own = new Set(viewer.accountKeys)
  const peopleIds = [...roles]
    .filter(([id, role]) => accounts.has(id) && !own.has(id) && id !== viewer.accountId && role !== 'observer')
    .map(([id]) => id)
  const names = await resolveDisplayNames([...new Set([
    ...peopleIds,
    ...conversations.flatMap(conversation => [...conversation.audience, ...conversation.dormantGuests])
  ])])
  const person = (accountId: string) => ({ accountId, displayName: names.get(accountId) || 'Unknown member' })
  const byName = (a: { displayName: string }, b: { displayName: string }) => a.displayName.localeCompare(b.displayName)
  const viewerRole = roles.get(viewer.accountId)
  const positions = await store.readPositions(worldId, viewer.accountId)

  return {
    accountId: viewer.accountId,
    people: viewerRole && viewerRole !== 'observer' ? peopleIds.map(person).sort(byName) : [],
    conversations: await Promise.all(conversations.map(async (conversation) => {
      const other = [...conversation.audience].find(id => !own.has(id) && id !== viewer.accountId) ?? ''
      const otherName = person(other).displayName
      const title = conversation.kind === 'table'
        ? 'Table'
        : conversation.kind === 'party' ? conversation.partyName ?? 'Party' : otherName
      const destination = conversation.kind === 'table'
        ? `Table chat for ${conversation.campaignName} — everyone in the Campaign, and the GM`
        : conversation.kind === 'party'
          ? `Party chat for ${conversation.partyName} (${conversation.campaignName}) — participants only`
          : `Private message to ${otherName}`
      const lastSeq = await store.latestSeq(conversation.storageKeys)
      const readSeq = positions.get(conversation.key) ?? 0
      const canManageGuests = conversation.kind === 'party' && viewerIn(conversation.owners, viewer)

      return {
        key: conversation.key,
        kind: conversation.kind,
        title,
        destination,
        campaignId: conversation.campaignId,
        campaignName: conversation.campaignName,
        unread: lastSeq > readSeq ? await store.countUnread(conversation.storageKeys, readSeq, viewer.accountKeys) : 0,
        lastSeq,
        participants: conversation.kind === 'party'
          ? [
              ...[...conversation.audience].map(id => ({ ...person(id), invited: conversation.guests.has(id), suspended: false })),
              ...(canManageGuests ? [...conversation.dormantGuests].map(id => ({ ...person(id), invited: true, suspended: true })) : [])
            ].sort(byName)
          : [],
        inviteCandidates: canManageGuests
          ? [...conversation.eligibleGuests].filter(id => !conversation.audience.has(id)).map(person).sort(byName)
          : [],
        canManageGuests
      }
    }))
  }
}

export async function getChatMessages(context: ChatRequestContext, input: { conversation: unknown, before?: unknown }) {
  const conversation = await authorize(context, input.conversation)
  const before = Number(input.before)
  const page = await store.readMessages(conversation.storageKeys, {
    before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
    limit: CHAT_PAGE_SIZE
  })
  const messages = page.messages.map(message => ({ ...message, conversation: conversation.key }))
  return { messages: await withSenderNames(messages), hasMore: page.hasMore }
}

export async function sendChatMessage(
  context: ChatRequestContext,
  input: { conversation?: unknown, body?: unknown, clientMessageId?: unknown, senderAccountId?: unknown }
) {
  // The composer says who it believes is sending; a session that changed
  // underneath it (another tab) must not send one Account's words as another.
  if (input.senderAccountId !== context.viewer.accountId) {
    throw createError({ statusCode: 409, statusMessage: 'The signed-in account changed. Reload before sending.' })
  }
  const body = normalizeChatBody(input.body)
  if (!body) {
    throw createError({ statusCode: 400, statusMessage: 'Message is empty' })
  }
  if (body.length > CHAT_BODY_MAX_LENGTH) {
    throw createError({ statusCode: 400, statusMessage: `Messages are limited to ${CHAT_BODY_MAX_LENGTH} characters` })
  }
  if (!isClientMessageId(input.clientMessageId)) {
    throw createError({ statusCode: 400, statusMessage: 'clientMessageId is required' })
  }

  const conversation = await authorize(context, input.conversation)
  const { message, created } = await store.insertMessage({
    worldId: context.worldId,
    conversation: conversation.key,
    senderAccountId: context.viewer.accountId,
    body,
    clientMessageId: input.clientMessageId
  })

  if (created) {
    // Resolved again AFTER the write, so delivery reflects membership now.
    const current = await createChatDirectory(context.worldId).resolve(conversation.key)
    if (current) notifyChatAccounts(context.worldId, current.audience, conversation.key)
  }

  return { message: (await withSenderNames([message]))[0]! }
}

export async function markChatRead(context: ChatRequestContext, input: { conversation?: unknown, seq?: unknown }) {
  const conversation = await authorize(context, input.conversation)
  const seq = Number(input.seq)
  if (!Number.isSafeInteger(seq) || seq <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'seq is required' })
  }
  // Never past what exists, so a later message cannot arrive already read.
  const position = Math.min(seq, await store.latestSeq(conversation.storageKeys))
  if (position > 0) {
    await store.saveReadPosition(context.worldId, context.viewer.accountId, conversation.key, position)
    notifyChatAccounts(context.worldId, new Set(context.viewer.accountKeys), conversation.key)
  }
  return { ok: true }
}

export async function changePartyGuest(
  context: ChatRequestContext,
  input: { conversation?: unknown, accountId?: unknown },
  action: 'add' | 'remove'
) {
  const conversation = await authorize(context, input.conversation)
  const accountId = typeof input.accountId === 'string' ? input.accountId : ''
  if (conversation.kind !== 'party' || !accountId) {
    throw createError({ statusCode: 400, statusMessage: 'A Party conversation and accountId are required' })
  }
  const isOwner = viewerIn(conversation.owners, context.viewer)
  const removingSelf = action === 'remove' && context.viewer.accountKeys.includes(accountId)
  if (!isOwner && !removingSelf) {
    throw createError({ statusCode: 403, statusMessage: 'Only a Player with a character in this Party can change who is invited' })
  }

  if (action === 'add') {
    if (!conversation.eligibleGuests.has(accountId)) {
      throw createError({ statusCode: 400, statusMessage: 'Only Campaign members and the GM can be invited' })
    }
    if (!conversation.owners.has(accountId)) {
      await store.addPartyGuest(context.worldId, conversation.key, accountId, context.viewer.accountId)
    }
  } else {
    // The invitation may have been stored under the guest's legacy id.
    const legacy = isUuid(accountId) ? await listLegacyDirectusUuidSubjectsForAccount(accountId) : []
    for (const id of [accountId, ...legacy]) await store.removePartyGuest(conversation.key, id)
  }

  notifyChatAccounts(context.worldId, new Set([...conversation.audience, accountId]), conversation.key)
  return { ok: true }
}
