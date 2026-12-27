import { directusServiceRequest } from '../../../../../utils/directus'
import { requireCapability } from '../../../../../utils/authorization'

async function deleteMany(collection: string, entityId: string) {
  const res = await directusServiceRequest(`/items/${collection}`, {
    method: 'GET',
    query: {
      filter: {
        entity_id: { _eq: entityId }
      },
      fields: 'id',
      limit: -1
    }
  })

  const rows = Array.isArray(res?.data) ? res.data : []

  for (const row of rows) {
    await directusServiceRequest(`/items/${collection}/${row.id}`, {
      method: 'DELETE'
    })
  }

  return rows.length
}

export default defineEventHandler(async (event) => {
  const worldId = String(getRouterParam(event, 'id') || '')
  const entityId = String(getRouterParam(event, 'entityId') || '')

  if (!worldId || !entityId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing world id or entity id'
    })
  }

  const principal = event.context.principal ?? null
  if (!principal) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  requireCapability(principal, 'world.entity.delete', { kind: 'world', worldId })

  const entityRes = await directusServiceRequest(`/items/entities/${entityId}`, {
    method: 'GET',
    query: { fields: '*' }
  })

  const entity = entityRes?.data || null

  if (!entity || String(entity.world_id) !== String(worldId)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Entity not found in this world'
    })
  }

  // PERMANENT DELETION OF AN ENCOUNTER IS DEFERRED. An encounter is ended
  // (archived), never purged: its revisions are the canonical record, and
  // removing the entity row while leaving revisions/slot rows behind is the
  // one path that could orphan them. A purge needs its own design (revisions,
  // slot, roll links, retention) and is not offered here.
  if (String(entity.entity_type) === 'encounter') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Encounters are ended, not deleted. End it from the roster; ended encounters are kept.'
    })
  }

  await deleteMany('block_instances', entityId)
  await deleteMany('entity_actions', entityId)
  await deleteMany('entity_statblocks', entityId)
  await deleteMany('monster_profiles', entityId)

  await directusServiceRequest(`/items/entities/${entityId}`, {
    method: 'DELETE'
  })

  return {
    ok: true,
    deleted: true,
    entityId
  }
})
