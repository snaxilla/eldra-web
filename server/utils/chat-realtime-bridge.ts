// World Chat -- realtime nudges. Same in-process SSE registry shape as
// roll-realtime-bridge.ts, and the same limitation: one server instance.
//
// A nudge carries NO message content, names or participants -- only which
// conversation changed. The client then re-reads through the authorized HTTP
// routes. The recipient list is computed by the caller from live membership
// at the moment of delivery, never from what was true at subscribe time.

// `notice` is a private, content-free pointer to a durable record the recipient
// then reads through its own authorized route (e.g. a reward they received). It
// rides the same per-Account connection; only the addressed Accounts get it.
export type ChatNudge = { type: 'chat', conversation: string } | { type: 'notice', id: number }

type ChatClient = { worldId: string, accountKeys: readonly string[], send: (payload: ChatNudge) => void }

const GLOBAL_KEY = '__eldraChatRealtimeBus'

function clients(): Set<ChatClient> {
  const holder = globalThis as unknown as Record<string, Set<ChatClient> | undefined>
  holder[GLOBAL_KEY] ??= new Set()
  return holder[GLOBAL_KEY]
}

export function registerChatClient(client: ChatClient): () => void {
  clients().add(client)
  return () => {
    clients().delete(client)
  }
}

export function notifyChatAccounts(worldId: string, audience: ReadonlySet<string>, conversation: string): void {
  for (const client of clients()) {
    if (client.worldId !== worldId || !client.accountKeys.some(key => audience.has(key))) continue
    try {
      client.send({ type: 'chat', conversation })
    } catch {
      // One dead connection must not stop delivery to the others.
    }
  }
}

export function notifyNoticeAccounts(worldId: string, audience: ReadonlySet<string>, id: number): void {
  for (const client of clients()) {
    if (client.worldId !== worldId || !client.accountKeys.some(key => audience.has(key))) continue
    try {
      client.send({ type: 'notice', id })
    } catch {
      // One dead connection must not stop delivery to the others.
    }
  }
}
