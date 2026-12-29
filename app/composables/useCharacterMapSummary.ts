// The Map inspector's character summary: one read-only view of one character.
//
// LIVE UPDATES reuse the established stream -- useCharacterLiveSync joins the
// ONE shared per-World character stream (live-sync-registry.ts) and a
// RefreshCoordinator decides when to re-read. This adds no EventSource, no
// timer and no polling of its own.
//
// STALE RESPONSES: the host mounts this keyed by character id, so selecting
// someone else unmounts it; unmounting disposes the coordinator, and a disposed
// coordinator never applies a late response. Nothing is shared between two
// characters' instances.
//
// FAILURE: an outage is never a deletion. A read the server DENIES (401/403/404)
// is "restricted" (the public inspector stays as is); anything else is an
// honest, retryable error that keeps the last good summary on screen.
import { createRefreshCoordinator } from '~/lib/characters/live-sync'
import type { CharacterMapSummary } from '~/lib/characters/map-summary'

type SummaryResponse =
  | { available: true; summary: CharacterMapSummary }
  | { available: false; reason: string; message?: string }

export type CharacterMapSummaryStatus = 'loading' | 'ready' | 'restricted' | 'unavailable' | 'error'

export function useCharacterMapSummary(worldId: Ref<string>, characterId: Ref<string>) {
  const status = ref<CharacterMapSummaryStatus>('loading')
  const summary = ref<CharacterMapSummary | null>(null)
  // True while a refresh failed but an older summary is still shown.
  const refreshFailed = ref(false)
  let dataReadAt = 0

  const coordinator = createRefreshCoordinator<SummaryResponse>({
    fetchState: () => $fetch<SummaryResponse>(
      `/api/worlds/${worldId.value}/characters/${characterId.value}/summary`,
      { cache: 'no-store' }
    ),
    apply(response) {
      dataReadAt = Date.now()
      refreshFailed.value = false
      if (response.available) {
        summary.value = response.summary
        status.value = 'ready'
      } else {
        summary.value = null
        status.value = 'unavailable'
      }
    },
    onError(error) {
      const code = (error as { statusCode?: number, status?: number })?.statusCode ?? (error as { status?: number })?.status
      if (code === 401 || code === 403 || code === 404) {
        summary.value = null
        status.value = 'restricted'
        return
      }
      if (summary.value) refreshFailed.value = true
      else status.value = 'error'
    }
  })

  useCharacterLiveSync(worldId, characterId, {
    originId: '',
    coordinator,
    dataReadAt: () => dataReadAt,
    onAccessLost: () => {
      summary.value = null
      status.value = 'restricted'
    }
  })

  if (import.meta.client) coordinator.requestRefreshNow()

  function retry() {
    if (!summary.value) status.value = 'loading'
    coordinator.requestRefreshNow()
  }

  return { status, summary, refreshFailed, retry }
}
