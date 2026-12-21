// World Chat -- shared types and pure helpers. No I/O, no storage-engine
// shapes: this is the product model both server/api/worlds/[id]/chat/** and
// the client speak. See .github/docs/architecture/chat.md.

export const CHAT_BODY_MAX_LENGTH = 2000
export const CHAT_PAGE_SIZE = 40

export type ChatConversationKind = 'table' | 'party' | 'direct'

export type ChatPerson = { accountId: string, displayName: string }

export type ChatMessage = {
  id: string
  conversation: string
  senderAccountId: string
  senderName: string
  body: string
  // Ordering and pagination cursor. Larger is newer.
  seq: number
  sentAt: string
}

export type ChatConversation = {
  key: string
  kind: ChatConversationKind
  title: string
  // Shown above the composer so the destination is obvious before sending.
  destination: string
  campaignId: string | null
  campaignName: string | null
  unread: number
  lastSeq: number
  // Party conversations only.
  // `suspended`: invited, but currently without access.
  participants: (ChatPerson & { invited: boolean, suspended: boolean })[]
  inviteCandidates: ChatPerson[]
  canManageGuests: boolean
}

export type ChatOverview = {
  accountId: string
  conversations: ChatConversation[]
  // World members a private conversation can be started with.
  people: ChatPerson[]
}

export type ChatConversationRef =
  | { kind: 'table', campaignId: string }
  | { kind: 'party', partyId: string }
  | { kind: 'direct', worldId: string, accountIds: [string, string] }

const ID_PATTERN = /^[0-9a-zA-Z-]{1,64}$/

export function tableConversationKey(campaignId: string): string {
  return `table:${campaignId}`
}

export function partyConversationKey(partyId: string): string {
  return `party:${partyId}`
}

export function directConversationKey(worldId: string, a: string, b: string): string {
  const [first, second] = [a, b].sort()
  return `direct:${worldId}:${first}:${second}`
}

// People with no private conversation yet. Matched by Account id through the
// conversation key: display names are not unique.
export function newChatRecipients(
  worldId: string,
  ownAccountId: string,
  people: readonly ChatPerson[],
  conversations: readonly Pick<ChatConversation, 'key'>[]
): ChatPerson[] {
  const taken = new Set(conversations.map(conversation => conversation.key))
  return people.filter(person => !taken.has(directConversationKey(worldId, ownAccountId, person.accountId)))
}

// Only canonical keys parse, so one conversation can never be addressed by
// two different strings.
export function parseConversationKey(key: unknown): ChatConversationRef | null {
  if (typeof key !== 'string') return null
  const parts = key.split(':')
  if (!parts.slice(1).every(part => ID_PATTERN.test(part))) return null

  if (parts[0] === 'table' && parts.length === 2) return { kind: 'table', campaignId: parts[1]! }
  if (parts[0] === 'party' && parts.length === 2) return { kind: 'party', partyId: parts[1]! }
  if (parts[0] === 'direct' && parts.length === 4) {
    const [, worldId, a, b] = parts as [string, string, string, string]
    if (a >= b) return null
    return { kind: 'direct', worldId, accountIds: [a, b] }
  }
  return null
}

// Plain text only. Line endings are normalised, outer blank space trimmed.
export function normalizeChatBody(input: unknown): string {
  return typeof input === 'string' ? input.replace(/\r\n?/g, '\n').trim() : ''
}

export function isClientMessageId(input: unknown): input is string {
  return typeof input === 'string' && /^[0-9a-zA-Z-]{8,64}$/.test(input)
}

export function mergeChatMessages(existing: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>()
  for (const message of existing) byId.set(message.id, message)
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id))
}

export function totalUnread(conversations: readonly ChatConversation[]): number {
  return conversations.reduce((sum, conversation) => sum + conversation.unread, 0)
}

export type ChatDraft = { body: string, clientMessageId: string }

// A retry of unchanged text keeps its id (so the server can recognise an
// already-saved message); edited text is a different message.
export function editDraft(draft: ChatDraft | undefined, body: string, newId: () => string): ChatDraft {
  if (draft && draft.body === body) return draft
  return { body, clientMessageId: newId() }
}

export type ChatWindowRect = { x: number, y: number, width: number, height: number }

export const CHAT_WINDOW_MIN = { width: 300, height: 340 }

export function defaultChatWindowRect(viewport: { width: number, height: number }): ChatWindowRect {
  return clampChatWindowRect(
    { x: viewport.width - 400, y: viewport.height - 560, width: 384, height: 536 },
    viewport
  )
}

// Keeps the whole window inside the viewport, so it stays reachable after
// the viewport shrinks or a remembered placement came from a larger screen.
export function clampChatWindowRect(rect: ChatWindowRect, viewport: { width: number, height: number }): ChatWindowRect {
  const width = Math.min(Math.max(rect.width, CHAT_WINDOW_MIN.width), Math.max(viewport.width - 16, 0))
  const height = Math.min(Math.max(rect.height, CHAT_WINDOW_MIN.height), Math.max(viewport.height - 16, 0))
  return {
    width,
    height,
    x: Math.min(Math.max(rect.x, 8), Math.max(viewport.width - width - 8, 8)),
    y: Math.min(Math.max(rect.y, 8), Math.max(viewport.height - height - 8, 8))
  }
}

export type ChatPoint = { x: number, y: number }

// Further than this and a press on the Chat button is a drag, not a click.
// Fingers wobble more than mice.
export function isChatLauncherDrag(dx: number, dy: number, pointerType: string): boolean {
  return Math.hypot(dx, dy) > (pointerType === 'mouse' ? 4 : 10)
}

// Top-left of the collapsed Chat button, kept wholly on screen.
export function clampChatLauncher(point: ChatPoint, size: { width: number, height: number }, viewport: { width: number, height: number }): ChatPoint {
  return {
    x: Math.min(Math.max(point.x, 8), Math.max(viewport.width - size.width - 8, 8)),
    y: Math.min(Math.max(point.y, 8), Math.max(viewport.height - size.height - 8, 8))
  }
}

// A remembered position, or null (the default corner) for anything unusable.
export function parseChatPoint(value: unknown): ChatPoint | null {
  const { x, y } = (value ?? {}) as { x?: unknown, y?: unknown }
  return Number.isFinite(x) && Number.isFinite(y) ? { x: x as number, y: y as number } : null
}

// The newest message whose bottom edge is inside the visible part of the
// list -- what "has been viewed" means for read state.
export function highestViewedSeq(
  items: readonly { seq: number, top: number, bottom: number }[],
  view: { top: number, bottom: number }
): number {
  let highest = 0
  for (const item of items) {
    if (item.bottom <= view.bottom + 4 && item.bottom > view.top && item.seq > highest) highest = item.seq
  }
  return highest
}
