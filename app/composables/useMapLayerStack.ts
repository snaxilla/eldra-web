// World Map layer stack -- client state + mutations for the Photoshop-style
// layer panel. Owns: the layer list (bottom -> top), the structural revision
// used for conditional writes, this viewer's PERSONAL hidden-layer set, and
// the per-content-type "active destination" layer. Talks only to
// /api/worlds/:id/maps/:mapId/layer-stack/** (never Directus).
//
// Three kinds of state, deliberately separate:
//   - shared/authored (name, order, opacity, lock): comes from the server and
//     every viewer sees the same value;
//   - audience (who may see a layer): Owner/GM only, a different endpoint
//     (layer-visibility) that the page owns -- nothing here sends it;
//   - personal (the eye toggle): this viewer's display only, kept in
//     localStorage per map, never sent anywhere.
import type { LayerContentType } from '~/lib/eldra/map-layer-stack'
import { resolveDestinationLayer } from '~/lib/eldra/map-layer-stack'

export type ClientStackLayer = {
  layerId: string
  name: string
  contentType: LayerContentType
  locked: boolean
  opacity: number
  // Owner/GM only (the server omits it for everyone else).
  audience?: 'world' | 'private' | null
}

type StackResponse = {
  revision: number | null
  persisted: boolean
  layers: ClientStackLayer[]
}

export type DeleteDisposition =
  | { kind: 'move'; toLayerId: string }
  | { kind: 'delete'; confirmObjectIds: string[] }

function errorInfo(error: unknown): { status: number; code: string; message: string } {
  const e = error as { statusCode?: number; status?: number; statusMessage?: string; data?: { statusMessage?: string; data?: { code?: string } } }
  return {
    status: Number(e?.statusCode ?? e?.status ?? 0),
    code: String(e?.data?.data?.code || ''),
    message: String(e?.data?.statusMessage || e?.statusMessage || 'Something went wrong.')
  }
}

export function useMapLayerStack(worldId: Ref<string>, mapId: Ref<string>) {
  const layers = ref<ClientStackLayer[]>([])
  const revision = ref<number | null>(null)
  const persisted = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const loaded = ref(false)
  const hiddenLayerIds = ref<string[]>([])
  const activeLayerByType = ref<Partial<Record<LayerContentType, string>>>({})

  const base = () => `/api/worlds/${worldId.value}/maps/${mapId.value}/layer-stack`
  const hiddenKey = () => `eldra:map-hidden-layers:${mapId.value}`

  function readHidden() {
    if (!import.meta.client || !mapId.value) {
      hiddenLayerIds.value = []
      return
    }
    try {
      const raw = JSON.parse(localStorage.getItem(hiddenKey()) || '[]')
      hiddenLayerIds.value = Array.isArray(raw) ? raw.map(String) : []
    } catch {
      hiddenLayerIds.value = []
    }
  }

  function writeHidden() {
    if (!import.meta.client || !mapId.value) return
    try {
      localStorage.setItem(hiddenKey(), JSON.stringify(hiddenLayerIds.value))
    } catch {
      // Private mode/quota: the toggle still works for this session.
    }
  }

  async function load() {
    if (!mapId.value) return
    loading.value = true
    try {
      const result = await $fetch<StackResponse>(base())
      layers.value = result?.layers || []
      revision.value = result?.revision ?? null
      persisted.value = result?.persisted === true
      error.value = ''
      loaded.value = true
      // Forget remembered destinations / hidden ids for layers that are gone.
      const ids = new Set(layers.value.map((layer) => layer.layerId))
      hiddenLayerIds.value = hiddenLayerIds.value.filter((id) => ids.has(id))
      activeLayerByType.value = Object.fromEntries(
        Object.entries(activeLayerByType.value).filter(([, id]) => ids.has(String(id)))
      ) as Partial<Record<LayerContentType, string>>
    } catch (e) {
      error.value = errorInfo(e).message
    } finally {
      loading.value = false
    }
  }

  // Runs one mutation. A stale-revision rejection (someone else changed the
  // structure) refreshes the stack and reports it plainly; any other failure
  // is reported without pretending it worked. Returns the response or null.
  async function mutate<T>(run: () => Promise<T>, after?: () => Promise<void>): Promise<T | null> {
    saving.value = true
    error.value = ''
    try {
      const result = await run()
      await load()
      if (after) await after()
      return result
    } catch (e) {
      const info = errorInfo(e)
      // The failure may mean our picture is old (stale, deleted layer, ...):
      // refresh first (load() clears the error), THEN report why.
      await load()
      if (after) await after()
      error.value = info.message
      return null
    } finally {
      saving.value = false
    }
  }

  const expected = () => revision.value ?? undefined

  function createLayer(input: { contentType: LayerContentType; name?: string; aboveLayerId?: string | null }, after?: () => Promise<void>) {
    return mutate(async () => {
      const result = await $fetch<{ layerId: string }>(`${base()}/layers`, {
        method: 'POST',
        body: { ...input, expectedRevision: expected() }
      })
      activeLayerByType.value = { ...activeLayerByType.value, [input.contentType]: result.layerId }
      return result
    }, after)
  }

  function updateLayer(layerId: string, patch: { name?: string; locked?: boolean; opacity?: number }) {
    // Optimistic for instant slider/toggle feedback; load() reconciles.
    layers.value = layers.value.map((layer) => (layer.layerId === layerId ? { ...layer, ...patch } : layer))
    return mutate(() => $fetch(`${base()}/layers/${encodeURIComponent(layerId)}`, { method: 'PATCH', body: patch }))
  }

  // `order` is bottom -> top, covering the layers this viewer can see.
  function reorderLayers(order: string[], after?: () => Promise<void>) {
    return mutate(() => $fetch(`${base()}/reorder`, {
      method: 'POST',
      body: { order, expectedRevision: expected() }
    }), after)
  }

  function moveObject(
    input: { objectId: string; contentType: LayerContentType; toLayerId: string; index?: number },
    after?: () => Promise<void>
  ) {
    return mutate(() => $fetch<{ revision: number }>(`${base()}/move-object`, {
      method: 'POST',
      body: { ...input, expectedRevision: expected() }
    }), after)
  }

  function deleteLayer(layerId: string, disposition: DeleteDisposition | null, after?: () => Promise<void>) {
    return mutate(() => $fetch<{ movedObjectIds: string[]; deletedObjectIds: string[]; failedObjectIds: string[] }>(
      `${base()}/layers/${encodeURIComponent(layerId)}`,
      { method: 'DELETE', body: { disposition, expectedRevision: expected() } }
    ), after)
  }

  function isHiddenByMe(layerId: string) {
    return hiddenLayerIds.value.includes(layerId)
  }

  function togglePersonalVisibility(layerId: string) {
    hiddenLayerIds.value = isHiddenByMe(layerId)
      ? hiddenLayerIds.value.filter((id) => id !== layerId)
      : [...hiddenLayerIds.value, layerId]
    writeHidden()
  }

  function setActiveLayer(layerId: string) {
    const layer = layers.value.find((entry) => entry.layerId === layerId)
    if (layer) activeLayerByType.value = { ...activeLayerByType.value, [layer.contentType]: layerId }
  }

  function destinationFor(contentType: LayerContentType) {
    return resolveDestinationLayer(layers.value, contentType, activeLayerByType.value[contentType])
  }

  watch(mapId, () => {
    layers.value = []
    revision.value = null
    loaded.value = false
    activeLayerByType.value = {}
    readHidden()
  }, { immediate: true })

  return {
    layers,
    revision,
    persisted,
    loading,
    saving,
    error,
    loaded,
    hiddenLayerIds,
    activeLayerByType,
    load,
    createLayer,
    updateLayer,
    reorderLayers,
    moveObject,
    deleteLayer,
    isHiddenByMe,
    togglePersonalVisibility,
    setActiveLayer,
    destinationFor
  }
}
