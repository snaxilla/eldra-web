import { requireCapability } from '../../../../utils/authorization'

function baseUrl() {
  return (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
}

function token() {
  return process.env.DIRECTUS_TOKEN || ''
}

async function dxFetch(path: string, options: RequestInit = {}) {
  const res = await fetch(`${baseUrl()}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token()}`,
      ...(typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  })

  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch {}

  if (!res.ok) {
    throw createError({
      statusCode: res.status,
      statusMessage: json?.errors?.[0]?.message || json?.message || text || `Directus error (${res.status})`
    })
  }

  return json
}

export default defineEventHandler(async (event) => {
  const worldId = Number(getRouterParam(event, 'id') || 0)
  const entityId = Number(getRouterParam(event, 'entityId') || 0)
  const body = await readBody(event)

  if (!worldId || !entityId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing world or entity id' })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.edit', { kind: 'world', worldId: String(worldId) })

  const entityRes = await dxFetch(`/items/entities/${entityId}?fields=id,world_id,entity_type`)
  const entity = entityRes?.data

  if (!entity || Number(entity.world_id) !== worldId) {
    throw createError({ statusCode: 404, statusMessage: 'Entity not found in this world' })
  }

  // An encounter's title and visibility are owned by the encounter tracker
  // (Show to Players / set-title); a generic edit must not bypass them.
  if (String(entity.entity_type) === 'encounter') {
    throw createError({ statusCode: 403, statusMessage: 'Encounters are edited through the encounter tracker' })
  }

  const patch: any = {}

  if (body?.title !== undefined) patch.title = String(body.title || '').trim()
  if (body?.slug !== undefined) patch.slug = String(body.slug || '').trim()
  if (body?.summary !== undefined) patch.summary = String(body.summary || '').trim()

  if (!Object.keys(patch).length) {
    throw createError({ statusCode: 400, statusMessage: 'No supported fields provided' })
  }

  const saved = await dxFetch(`/items/entities/${entityId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  })

  return { success: true, entity: saved?.data || null }
})
