// useBringPlayers -- the GM-side logic of "Bring Players to Map".
//
// Talks only to POST /api/worlds/:id/maps/:mapId/activate (preview with dryRun,
// then send) and, for the access-first step, to the EXISTING map visibility route.
// It never decides who may open a map: the server resolves recipients from
// existing memberships and refuses while any intended recipient cannot open the
// map. See server/utils/map-activation.ts.
export type BringTarget = { mapId: string, mapTitle: string, encounterId?: string | null }

export type BringPreview = {
  map: { id: string, title: string }
  recipients: string[]
  cannotOpen: { accountId: string, displayName: string }[]
  encounterPublished: boolean | null
}

type AudienceOption = { key: string, label: string, audience: Record<string, unknown> }

type FetchFailure = { statusMessage?: string, data?: { statusMessage?: string, data?: Partial<BringPreview> & { reason?: string } } }

export function useBringPlayers(worldId: Ref<string>) {
  const target = ref<BringTarget | null>(null)
  const options = ref<AudienceOption[]>([{ key: 'world', label: 'All Players in this World', audience: { kind: 'world-players' } }])
  const audienceKey = ref('world')
  const includeEncounter = ref(true)
  const preview = ref<BringPreview | null>(null)
  const loading = ref(false)
  const sending = ref(false)
  const revealing = ref(false)
  const error = ref('')
  const result = ref('')
  let requestId = ''

  const audience = computed(() => options.value.find((option) => option.key === audienceKey.value)?.audience ?? { kind: 'world-players' })
  const url = (suffix = '') => `/api/worlds/${worldId.value}/maps/${target.value?.mapId}/activate${suffix}`

  async function loadAudiences() {
    const base: AudienceOption[] = [{ key: 'world', label: 'All Players in this World', audience: { kind: 'world-players' } }]
    try {
      const rail = await $fetch<{ contexts: Array<{ key: string, campaignId: string, campaignName: string, partyId: string | null, partyName: string | null }> }>(`/api/worlds/${worldId.value}/party-rail`)
      const seen = new Set<string>()
      for (const context of rail.contexts) {
        if (!seen.has(context.campaignId)) {
          seen.add(context.campaignId)
          base.push({ key: `campaign:${context.campaignId}`, label: `Campaign: ${context.campaignName} (all members)`, audience: { kind: 'campaign', campaignId: context.campaignId } })
        }
        base.push({
          key: `party:${context.key}`,
          label: context.partyName ? `Party: ${context.campaignName} — ${context.partyName}` : `Campaign: ${context.campaignName} (characters without a Party)`,
          audience: { kind: 'party', campaignId: context.campaignId, partyId: context.partyId }
        })
      }
    } catch { /* the World-wide audience always works */ }
    options.value = base
  }

  function describe(failure: unknown, fallback: string): string {
    const f = failure as FetchFailure | null
    return f?.data?.statusMessage || f?.statusMessage || fallback
  }

  async function refreshPreview() {
    if (!target.value) return
    loading.value = true
    error.value = ''
    try {
      const response = await $fetch<{ ok: true } & BringPreview>(url(), {
        method: 'POST',
        body: { audience: audience.value, dryRun: true, encounterId: target.value.encounterId ?? undefined }
      })
      preview.value = { map: response.map, recipients: response.recipients, cannotOpen: response.cannotOpen, encounterPublished: response.encounterPublished }
    } catch (failure) {
      preview.value = null
      error.value = describe(failure, 'Could not work out who would be moved.')
    } finally {
      loading.value = false
    }
  }

  async function openFor(next: BringTarget) {
    target.value = next
    result.value = ''
    error.value = ''
    preview.value = null
    includeEncounter.value = true
    requestId = globalThis.crypto.randomUUID()
    await loadAudiences()
    await refreshPreview()
  }

  function close() {
    target.value = null
    preview.value = null
    result.value = ''
    error.value = ''
  }

  async function chooseAudience(key: string) {
    audienceKey.value = key
    requestId = globalThis.crypto.randomUUID()
    await refreshPreview()
  }

  // The access-first remedy: the existing authorized reveal workflow for a map.
  async function revealMap() {
    if (!target.value || revealing.value) return
    revealing.value = true
    error.value = ''
    try {
      await $fetch(`/api/worlds/${worldId.value}/maps/${target.value.mapId}/visibility`, { method: 'POST', body: { visibility: 'world' } })
      await refreshPreview()
    } catch (failure) {
      error.value = describe(failure, 'Could not make the map visible.')
    } finally {
      revealing.value = false
    }
  }

  async function send(onlyAccessible = false) {
    if (!target.value || sending.value) return
    sending.value = true
    error.value = ''
    result.value = ''
    try {
      const response = await $fetch<{ delivered: number, recipients: number, encounterIncluded: boolean, repeated?: boolean }>(url(), {
        method: 'POST',
        body: {
          audience: audience.value,
          requestId,
          onlyAccessible,
          encounterId: includeEncounter.value ? (target.value.encounterId ?? undefined) : undefined
        }
      })
      const offline = Math.max(0, response.recipients - response.delivered)
      result.value = `Asked ${response.delivered} connected Player${response.delivered === 1 ? '' : 's'} to open "${target.value.mapTitle}"`
        + (response.encounterIncluded ? ' and the encounter' : '')
        + '.'
        + (offline > 0 ? ` ${offline} not connected right now will find it when they return; this does not follow them later.` : '')
    } catch (failure) {
      const data = (failure as FetchFailure)?.data?.data
      if (data?.cannotOpen) preview.value = { map: data.map ?? preview.value?.map ?? { id: target.value.mapId, title: target.value.mapTitle }, recipients: data.recipients ?? [], cannotOpen: data.cannotOpen, encounterPublished: data.encounterPublished ?? null }
      error.value = describe(failure, 'Could not bring Players to the map.')
    } finally {
      sending.value = false
    }
  }

  return { target, options, audienceKey, includeEncounter, preview, loading, sending, revealing, error, result, openFor, close, chooseAudience, revealMap, send, refreshPreview }
}

export type BringPlayers = ReturnType<typeof useBringPlayers>
