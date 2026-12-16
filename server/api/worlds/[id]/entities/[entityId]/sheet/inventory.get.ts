import {
  loadActiveCharacterSheet,
  loadInventoryRows
} from '../../../../../../utils/character-sheet-inventory'
import { requireCharacterReadById } from '../../../../../../utils/character-authorization'

export default defineEventHandler(async (event) => {
  const params = event.context.params || {}
  const worldId = String(params.id || '')
  const entityId = String(params.entityId || '')
  const principal = event.context.principal ?? null
  await requireCharacterReadById(principal, worldId, entityId)
  const sheet = await loadActiveCharacterSheet(worldId, entityId)

  return {
    sheetId: sheet.id,
    inventory: await loadInventoryRows(sheet.id)
  }
})
