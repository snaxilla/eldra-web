// The Owner/GM reward workflow's client calls, shared by the Game Admin
// Inventory panel and the map's "Grant Items or Currency…" dialog. It only
// talks to the existing endpoints (`/admin/grants`, `/items/normalized`,
// `/catalogue`); authorization, validation and the write all stay on the
// server.
//
// Which inventory model a character uses (legacy sheet or V2) and which
// currencies its ruleset declares come from the server (`GET /admin/grants`),
// never from this file: nothing here names a denomination.
import { searchCatalogueOptions } from '~/lib/characters/catalogue-option-search'

export type GrantCurrencyUnit = { unit: string, label: string, factor: number }
// `units` are the display units the ruleset presents the ONE stored denomination in (gp/sp/cp for D&D 2024).
export type GrantCurrencyOption = { id: string, label: string, unit: string, units?: GrantCurrencyUnit[] }
export type GrantOptions = { model: 'legacy' | 'v2', name: string, currencies: GrantCurrencyOption[] }

// An item the Owner/GM can pick: an imported item entity (legacy sheets) or a
// catalogue item reference (V2 characters).
export type GrantItemOption = {
  id?: string | number
  title?: string
  profile?: { name?: string }
  ref?: { packageId: string, slug: string }
  // One line of context (source, value, weight) so similar names can be told apart.
  detail?: string
}

type FetchFailure = { data?: { statusMessage?: string, message?: string }, message?: string }

export function grantErrorMessage(error: unknown, fallback: string): string {
  const failure = error as FetchFailure | undefined
  return failure?.data?.statusMessage || failure?.data?.message || failure?.message || fallback
}

type CatalogueItem = { packageId: string, slug: string, title: unknown, sourceBook?: string, presentation?: { facts?: Array<{ label: string, value: string }> } }

export function useWorldGrants(worldId: MaybeRefOrGetter<string>) {
  const base = () => `/api/worlds/${toValue(worldId)}`
  let catalogue: Promise<CatalogueItem[]> | null = null

  // A grant's durable identity. The same grant re-sent (a timeout, a lost
  // response, an uncertain commit) carries the same key, so the server returns
  // the one that committed instead of granting twice; a new grant (the previous
  // one succeeded, or different content) gets a fresh key.
  let attempt: { signature: string, key: string } | null = null
  function attemptKey(signature: string) {
    if (!attempt || attempt.signature !== signature) attempt = { signature, key: globalThis.crypto.randomUUID() }
    return attempt.key
  }
  async function once<T>(signature: string, send: (requestId: string) => Promise<T>): Promise<T> {
    const result = await send(attemptKey(signature))
    attempt = null
    return result
  }

  function loadOptions(targetEntityId: string) {
    return $fetch<GrantOptions>(`${base()}/admin/grants`, { query: { targetEntityId } })
  }

  // Rejects on failure, so the UI can say "could not search" instead of "no results".
  async function searchItems(query: string, model: GrantOptions['model'] = 'legacy', limit = 12): Promise<GrantItemOption[]> {
    const q = query.trim()
    if (q.length < 2) return []
    if (model === 'v2') {
      // The World's enabled content: the same catalogue the sheet's Add Item picker searches.
      catalogue ??= $fetch<{ items?: CatalogueItem[] }>(`${base()}/catalogue`).then(res => res.items ?? [])
      let items: CatalogueItem[]
      try {
        items = await catalogue
      } catch (error) {
        catalogue = null
        throw error
      }
      return searchCatalogueOptions(items, q, limit).map(item => ({
        id: `${item.packageId}::${item.slug}`,
        title: String(item.title),
        ref: { packageId: item.packageId, slug: item.slug },
        detail: [item.sourceBook, ...(item.presentation?.facts ?? []).map(fact => fact.value)].filter(Boolean).join(' · ')
      }))
    }
    const res = await $fetch<{ items?: GrantItemOption[] }>(`${base()}/items/normalized`, { query: { q, limit } })
    return Array.isArray(res?.items) ? res.items : []
  }

  function grantItem(input: { targetEntityId: string, item?: GrantItemOption | null, name: string, quantity: string | number, notes: string }) {
    return once(JSON.stringify(['item', input]), requestId => $fetch(`${base()}/admin/grants`, {
      method: 'POST',
      body: {
        requestId,
        action: 'item',
        targetEntityId: input.targetEntityId,
        ...(input.item?.ref ? { itemRef: input.item.ref } : { itemEntityId: input.item?.id ? String(input.item.id) : null }),
        name: input.name,
        quantity: input.quantity,
        notes: input.notes
      }
    }))
  }

  function grantCurrency(input: { targetEntityId: string, currencyId: string, model: GrantOptions['model'], amount: string | number, unit?: string, notes: string }) {
    return once(JSON.stringify(['currency', input]), requestId => $fetch(`${base()}/admin/grants`, {
      method: 'POST',
      body: {
        requestId,
        action: 'currency',
        targetEntityId: input.targetEntityId,
        ...(input.model === 'v2' ? { denominationId: input.currencyId, unit: input.unit } : { currency: input.currencyId }),
        amount: input.amount,
        notes: input.notes
      }
    }))
  }

  return { loadOptions, searchItems, grantItem, grantCurrency }
}

export type GrantSearchStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error'

// Debounced item search with explicit states, shared by the map dialog and Game
// Admin. Only the newest query may update the results (a slow earlier answer is
// dropped), and nothing is searched before the character's inventory model is
// known (`model` null), since the model decides which catalogue is searched.
export function useGrantItemSearch(grants: Pick<ReturnType<typeof useWorldGrants>, 'searchItems'>, model: Ref<GrantOptions['model'] | null>) {
  const query = ref('')
  const results = ref<GrantItemOption[]>([])
  const status = ref<GrantSearchStatus>('idle')
  const errorMessage = ref('')
  const selected = ref<GrantItemOption | null>(null)
  let timer: ReturnType<typeof setTimeout> | null = null
  let latest = 0

  const titleOf = (item: GrantItemOption | null) => String(item?.title || item?.profile?.name || '')

  async function run() {
    const mine = ++latest
    const value = query.value.trim()
    if (value.length < 2) {
      results.value = []
      status.value = 'idle'
      return
    }
    if (!model.value) {
      status.value = 'loading'
      return
    }
    status.value = 'loading'
    errorMessage.value = ''
    try {
      const found = await grants.searchItems(value, model.value)
      if (mine !== latest) return
      results.value = found
      status.value = found.length ? 'ready' : 'empty'
    } catch (error) {
      if (mine !== latest) return
      results.value = []
      errorMessage.value = grantErrorMessage(error, 'Item search is unavailable right now.')
      status.value = 'error'
    }
  }

  function schedule() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(run, 200)
  }

  watch(query, (value) => {
    if (selected.value && value === titleOf(selected.value)) return
    selected.value = null
    schedule()
  })
  // The model arriving (or changing with the chosen character) re-runs what was typed.
  watch(model, () => {
    selected.value = null
    results.value = []
    if (query.value.trim().length >= 2) schedule()
    else status.value = 'idle'
  })
  onBeforeUnmount(() => {
    if (timer) clearTimeout(timer)
    latest += 1
  })

  function pick(item: GrantItemOption) {
    latest += 1
    selected.value = item
    query.value = titleOf(item)
    results.value = []
    status.value = 'idle'
  }
  function reset() {
    latest += 1
    selected.value = null
    query.value = ''
    results.value = []
    status.value = 'idle'
  }

  const setQuery = (value: string) => { query.value = value }

  return { query, setQuery, results, status, errorMessage, selected, pick, reset, retry: run, titleOf }
}
