// World Map Quick Overlays / Area Templates -- client state. Talks only to
// /api/worlds/:id/maps/:mapId/area-templates. The server decides what this viewer
// may see and change; `canManage` here only shapes the interface.
// See .github/docs/architecture/area-templates.md.
import type { AreaTemplateShape, AreaTemplateView } from '~/lib/eldra/area-template'

export type AreaTemplateCreate = {
  shape: AreaTemplateShape
  x: number
  y: number
  radiusMeters?: number
  widthMeters?: number
  heightMeters?: number
  labelText?: string
  displayUnit?: string
  color?: string
  fillOpacity?: number
  visibility?: 'world' | 'private'
}

export type AreaTemplatePatch = Partial<Omit<AreaTemplateCreate, 'shape'>>

function errorMessage(error: unknown, fallback: string): string {
  // Refusals explain themselves; anything else gets the plain fallback.
  const e = error as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string } }
  const refusal = Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500
  return refusal ? String(e.data?.statusMessage || e.statusMessage || fallback) : fallback
}

export function useMapAreaTemplates(worldId: Ref<string>, mapId: Ref<string>) {
  const templates = ref<AreaTemplateView[]>([])
  const notice = ref('')
  // Only the newest read is applied, so a slow one cannot undo a later change.
  let read = 0

  const base = () => `/api/worlds/${worldId.value}/maps/${mapId.value}/area-templates`

  async function load() {
    const current = ++read
    const forMap = mapId.value
    if (!forMap) {
      templates.value = []
      return
    }
    try {
      const response = await $fetch<{ templates: AreaTemplateView[] }>(base())
      if (current === read && forMap === mapId.value) templates.value = response.templates
    } catch {
      // Fail closed: show nothing rather than something possibly withheld.
      if (current === read) templates.value = []
    }
  }

  // Every write ends by re-reading the authoritative list, success or not, so a
  // refused or failed change snaps back to what is really saved.
  async function write<T>(request: () => Promise<T>, failure: string): Promise<T | null> {
    notice.value = ''
    try {
      return await request()
    } catch (error) {
      notice.value = errorMessage(error, failure)
      return null
    } finally {
      await load()
    }
  }

  function create(input: AreaTemplateCreate) {
    return write(() => $fetch<{ template: AreaTemplateView }>(base(), { method: 'POST', body: input }), 'The overlay could not be placed.')
  }

  function update(templateId: string, patch: AreaTemplatePatch) {
    // Show the change at once; the re-read confirms or reverts it.
    read++
    templates.value = templates.value.map(item => item.id === templateId ? { ...item, ...patch } as AreaTemplateView : item)
    return write(() => $fetch<{ template: AreaTemplateView }>(`${base()}/${templateId}`, { method: 'PATCH', body: patch }), 'The overlay change was not saved.')
  }

  function remove(templateId: string) {
    return write(() => $fetch(`${base()}/${templateId}`, { method: 'DELETE' }), 'The overlay could not be removed.')
  }

  return { templates, notice, load, create, update, remove }
}
