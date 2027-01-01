// Trading for one V2 character, against the EXISTING inventory-transfer route
// (`/entities/:id/sheet/inventory-transfers`): the same offer / accept /
// decline / cancel lifecycle and permissions the legacy sheet uses, answered by
// the V2 service when the character has no legacy sheet. This only calls it and
// holds the answers; whether a trade is allowed, and whether the giver still
// has what was offered, is decided by the server when it happens.
export type TradeView = {
  id: number
  direction: 'incoming' | 'outgoing' | 'related'
  sourceName: string
  targetName: string
  kind: 'item' | 'currency'
  itemName: string
  quantity: number
  status: string
  message: string
}
export type TradeTarget = { entityId: number | string, name: string }

type FetchFailure = { data?: { statusMessage?: string }, statusMessage?: string, message?: string }
const failureMessage = (error: unknown, fallback: string) => {
  const failure = error as FetchFailure | undefined
  return failure?.data?.statusMessage || failure?.statusMessage || fallback
}

export function useCharacterTrades(worldId: Ref<string>, characterId: Ref<string>, onChanged: () => void) {
  const url = () => `/api/worlds/${worldId.value}/entities/${characterId.value}/sheet/inventory-transfers`
  const transfers = ref<TradeView[]>([])
  const targets = ref<TradeTarget[]>([])
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')

  const incoming = computed(() => transfers.value.filter(t => t.direction === 'incoming' && t.status === 'offered'))
  const outgoing = computed(() => transfers.value.filter(t => t.direction === 'outgoing' && t.status === 'offered'))
  const history = computed(() => transfers.value.filter(t => t.status !== 'offered').slice(0, 8))

  async function load() {
    try {
      const res = await $fetch<{ transfers?: TradeView[] }>(url())
      transfers.value = res.transfers ?? []
    } catch {
      // The Trade panel is secondary; the inventory itself still works.
    }
  }

  async function loadTargets() {
    if (targets.value.length) return
    try {
      const res = await $fetch<{ targets?: TradeTarget[] }>(url(), { query: { targets: '1' } })
      targets.value = res.targets ?? []
    } catch (failure) {
      error.value = failureMessage(failure, 'Could not load who can receive this.')
    }
  }

  // An offer's durable identity: the same offer re-sent (a lost response, an
  // uncertain commit) carries the same key, so the server returns the offer that
  // committed instead of creating a second; the next, different offer gets a new one.
  let attempt: { signature: string, key: string } | null = null
  const attemptKey = (signature: string) => {
    if (!attempt || attempt.signature !== signature) attempt = { signature, key: globalThis.crypto.randomUUID() }
    return attempt.key
  }
  const offer = (body: Record<string, unknown>, success: string) =>
    act({ ...body, requestId: attemptKey(JSON.stringify(body)) }, success).then((ok) => {
      if (ok) attempt = null
      return ok
    })

  // One action at a time: a second tap while one is in flight does nothing, and
  // the server re-checks the offer's state under lock regardless.
  async function act(body: Record<string, unknown>, success: string): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    error.value = ''
    notice.value = ''
    try {
      const res = await $fetch<{ transfers?: TradeView[] }>(url(), { method: 'POST', body })
      transfers.value = res.transfers ?? transfers.value
      notice.value = success
      onChanged()
      return true
    } catch (failure) {
      error.value = failureMessage(failure, 'That did not go through.')
      void load()
      return false
    } finally {
      busy.value = false
    }
  }

  return {
    transfers, targets, incoming, outgoing, history, busy, error, notice,
    load,
    loadTargets,
    offerItem: (input: { targetEntityId: string, instanceId: string, itemName: string, quantity: number, message?: string }) =>
      offer({ action: 'offer', kind: 'item', ...input }, `Offered ${input.quantity} × ${input.itemName}.`),
    offerCurrency: (input: { targetEntityId: string, denominationId: string, unit?: string, amount: number, message?: string }) =>
      offer({ action: 'offer', kind: 'currency', ...input }, 'Offer sent.'),
    accept: (transfer: TradeView) => act({ action: 'accept', transferId: transfer.id }, `Accepted ${transfer.itemName}.`),
    decline: (transfer: TradeView) => act({ action: 'decline', transferId: transfer.id }, 'Offer declined.'),
    cancel: (transfer: TradeView) => act({ action: 'cancel', transferId: transfer.id }, 'Offer cancelled.'),
    clearHistory: () => act({ action: 'clearHistory' }, 'History cleared.')
  }
}
