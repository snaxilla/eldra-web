import { loadSubclassOptionsForSheet } from '../../../../../../utils/character-sheet-subclasses'
import { requireCharacterReadById } from '../../../../../../utils/character-authorization'

export default defineEventHandler(async (event) => {
  const params = event.context.params || {}
  const worldId = String(params.id || '')
  const entityId = String(params.entityId || '')

  const principal = event.context.principal ?? null
  await requireCharacterReadById(principal, worldId, entityId)

  return await loadSubclassOptionsForSheet(worldId, entityId)
})
