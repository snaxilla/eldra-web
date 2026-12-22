// One enemy placement's own health, Owner/GM only. The server decides
// everything (clamping, temporary HP, the revision check); this only sends
// changes and shows what came back. Every change carries a requestId; a
// failed attempt is retried ONCE with the SAME id, which the server applies at
// most once, so a flaky connection never double-applies damage.
import type { TokenHealthOp, TokenHealthView } from '~/lib/eldra/map-token-health'

function newRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

type FetchError = { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string, data?: { health?: TokenHealthView } } }

export function useEnemyTokenHealth(worldId: Ref<string>, mapId: Ref<string>, tokenId: Ref<string>) {
  const health = ref<TokenHealthView | null>(null)
  const pending = ref(false)
  const error = ref('')
  // The token is gone, or this viewer may no longer see it: drop what was shown.
  const unavailable = ref(false)

  const url = () => `/api/worlds/${worldId.value}/maps/${mapId.value}/tokens/${tokenId.value}/health`

  function fail(raw: unknown, fallback: string) {
    const e = raw as FetchError
    if (e?.statusCode === 401 || e?.statusCode === 403 || e?.statusCode === 404) {
      health.value = null
      unavailable.value = true
      return
    }
    const refusal = Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500
    error.value = refusal ? String(e.data?.statusMessage || e.statusMessage || fallback) : fallback
    const current = e?.data?.data?.health
    if (current) health.value = current
  }

  async function load() {
    try {
      const response = await $fetch<{ health: TokenHealthView }>(url())
      health.value = response.health
      error.value = ''
    } catch (raw) {
      fail(raw, 'Could not load this enemy\'s health.')
    }
  }

  async function apply(change: TokenHealthOp): Promise<boolean> {
    if (pending.value) return false
    pending.value = true
    error.value = ''
    const body = { ...change, requestId: newRequestId(), ...(change.op === 'set-current' || change.op === 'set-temp' || change.op === 'set-max' ? { expectedRevision: health.value?.revision } : {}) }
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await $fetch<{ health: TokenHealthView }>(url(), { method: 'PATCH', body })
          health.value = response.health
          return true
        } catch (raw) {
          const e = raw as FetchError
          // Only a lost connection is worth retrying; the same requestId makes
          // that safe.
          if (e?.statusCode || attempt === 1) throw raw
        }
      }
      return false
    } catch (raw) {
      fail(raw, 'The change could not be saved.')
      return false
    } finally {
      pending.value = false
    }
  }

  return { health, pending, error, unavailable, load, apply }
}
