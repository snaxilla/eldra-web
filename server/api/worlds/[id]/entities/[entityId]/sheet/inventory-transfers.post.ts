import { handleInventoryTransferAction } from '../../../../../../utils/character-sheet-inventory-transfers'
import { handleV2TransferAction, resolveHoldingsModel } from '../../../../../../utils/character-v2-holdings'
import { requireCharacterControlById } from '../../../../../../utils/character-authorization'

export default defineEventHandler(async (event) => {
  const params = event.context.params || {}
  const body = await readBody(event)
  const worldId = String(params.id || '')
  const entityId = String(params.entityId || '')

  const principal = event.context.principal ?? null
  await requireCharacterControlById(principal, worldId, entityId)

  // V2 characters (no character_sheets row) trade through the V2 service; the
  // legacy service below is unchanged and still serves legacy sheets.
  const holder = await resolveHoldingsModel(worldId, entityId)
  if (holder.model === 'v2') return await handleV2TransferAction(worldId, holder, body || {})

  return await handleInventoryTransferAction(worldId, entityId, body || {})
})
