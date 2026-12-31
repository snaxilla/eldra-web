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

export type GrantCurrencyOption = { id: string, label: string, unit: string }
export type GrantOptions = { model: 'legacy' | 'v2', name: string, currencies: GrantCurrencyOption[] }

// An item the Owner/GM can pick: an imported item entity (legacy sheets) or a
// catalogue item reference (V2 characters).
export type GrantItemOption = {
  id?: string | number
  title?: string
  profile?: { name?: string }
  ref?: { packageId: string, slug: string }
}

type FetchFailure = { data?: { statusMessage?: string, message?: string }, message?: string }

export function grantErrorMessage(error: unknown, fallback: string): string {
  const failure = error as FetchFailure | undefined
  return failure?.data?.statusMessage || failure?.data?.message || failure?.message || fallback
}

type CatalogueItem = { packageId: string, slug: string, title: unknown, sourceBook?: string }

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

  async function searchItems(query: string, model: GrantOptions['model'] = 'legacy', limit = 12): Promise<GrantItemOption[]> {
    const q = query.trim()
    if (q.length < 2) return []
    try {
      if (model === 'v2') {
        catalogue ??= $fetch<{ items?: CatalogueItem[] }>(`${base()}/catalogue`).then(res => res.items ?? [])
        return searchCatalogueOptions(await catalogue, q, limit).map(item => ({
          id: `${item.packageId}::${item.slug}`,
          title: String(item.title),
          ref: { packageId: item.packageId, slug: item.slug }
        }))
      }
      const res = await $fetch<{ items?: GrantItemOption[] }>(`${base()}/items/normalized`, { query: { q, limit } })
      return Array.isArray(res?.items) ? res.items : []
    } catch {
      catalogue = null
      return []
    }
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

  function grantCurrency(input: { targetEntityId: string, currencyId: string, model: GrantOptions['model'], amount: string | number, notes: string }) {
    return once(JSON.stringify(['currency', input]), requestId => $fetch(`${base()}/admin/grants`, {
      method: 'POST',
      body: {
        requestId,
        action: 'currency',
        targetEntityId: input.targetEntityId,
        ...(input.model === 'v2' ? { denominationId: input.currencyId } : { currency: input.currencyId }),
        amount: input.amount,
        notes: input.notes
      }
    }))
  }

  return { loadOptions, searchItems, grantItem, grantCurrency }
}
