import { activationIsFresh } from '~/lib/eldra/map-activation'
import { hasWorkInProgress } from '~/lib/eldra/work-in-progress'
import { useWorldMapVisibilityStream, type MapActivation, type MapVisibilityStreamEvent } from '~/composables/useWorldMapVisibilityStream'

// Player side of "Bring Players to Map", owned by the World workspace so it works
// on ANY page of the current World (a character sheet, an article, another map),
// not only the World Map page. It listens on the one shared World stream (see
// lib/eldra/world-stream-registry.ts) -- no stream of its own.
//
// An activation is a one-shot hint: ignored if it is for another World, was already
// handled (by id, across reconnects), or has outlived its lifetime (measured from
// receipt, so clock skew cannot revive it). A viewer with unsaved work is asked,
// never moved. Moving is a plain router navigation to the map URL; the encounter,
// when one is attached, travels as `?encounter=` and is consumed by the map page.
const PROMPT_MS = 10 * 60_000
const NOTICE_MS = 8000

export function useWorldActivation(worldId: Ref<string>) {
  const route = useRoute()
  const prompt = ref<null | (MapActivation & { receivedAt: number })>(null)
  const notice = ref('')
  let promptTimer: ReturnType<typeof setTimeout> | null = null
  let noticeTimer: ReturnType<typeof setTimeout> | null = null

  const seenKey = () => `eldra:activation:seen:${worldId.value}`
  function alreadyHandled(id: string): boolean {
    try {
      const seen = JSON.parse(sessionStorage.getItem(seenKey()) ?? '[]') as string[]
      if (seen.includes(id)) return true
      sessionStorage.setItem(seenKey(), JSON.stringify([...seen, id].slice(-50)))
    } catch { /* storage unavailable: still once per page by prompt state */ }
    return false
  }

  function apply(activation: MapActivation) {
    prompt.value = null
    const onThatMap = route.path === `/worlds/${worldId.value}` && String(route.query.map ?? '') === activation.mapKey
    if (!onThatMap || activation.encounterId) {
      void navigateTo({
        path: `/worlds/${worldId.value}`,
        query: { map: activation.mapKey, ...(activation.encounterId ? { encounter: activation.encounterId } : {}) }
      })
    }
    if (!onThatMap) {
      notice.value = `The GM opened "${activation.mapTitle}".`
      if (noticeTimer) clearTimeout(noticeTimer)
      noticeTimer = setTimeout(() => { notice.value = '' }, NOTICE_MS)
    }
  }

  function handle(activation: MapActivation) {
    if (String(activation.worldId) !== String(worldId.value)) return
    if (!activationIsFresh(activation)) return
    if (alreadyHandled(activation.id)) return
    if (hasWorkInProgress(document.activeElement as HTMLElement | null)) {
      prompt.value = { ...activation, receivedAt: Date.now() }
      if (promptTimer) clearTimeout(promptTimer)
      promptTimer = setTimeout(() => {
        if (prompt.value?.id === activation.id) prompt.value = null
      }, PROMPT_MS)
      return
    }
    apply(activation)
  }

  useWorldMapVisibilityStream(worldId, (event: MapVisibilityStreamEvent) => {
    if (event.reason === 'activation') handle(event.activation)
  })
  onBeforeUnmount(() => {
    if (promptTimer) clearTimeout(promptTimer)
    if (noticeTimer) clearTimeout(noticeTimer)
  })

  return { prompt, notice, apply, dismiss: () => { prompt.value = null } }
}
