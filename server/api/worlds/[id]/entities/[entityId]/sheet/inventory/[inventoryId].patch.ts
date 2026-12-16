import { updateInventoryItemForSheet } from '../../../../../../../utils/character-sheet-inventory'
import { requireCharacterControlById } from '../../../../../../../utils/character-authorization'

export default defineEventHandler(async (event) => {
  const params = event.context.params || {}
  const body = await readBody(event)
  const worldId = String(params.id || '')
  const entityId = String(params.entityId || '')

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, entityId)

  return await updateInventoryItemForSheet(worldId, entityId, String(params.inventoryId || ''), body || {})
})
