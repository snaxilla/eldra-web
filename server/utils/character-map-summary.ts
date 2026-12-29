// The Map inspector's character summary -- one assembly, one derivation, one
// projection (app/lib/characters/map-summary.ts). It READS ONLY: nothing here
// writes, and it adds no stored summary. Authorization is the caller's
// (summary.get.ts applies the same read policy the sheet routes use).
import { assembleCharacter } from './character-assembly'
import { deriveFromAssembledCharacter } from './character-derived'
import { projectCharacterMapSummary, type CharacterMapSummary } from '../../app/lib/characters/map-summary'

export type CharacterMapSummaryResult =
  | { available: true; summary: CharacterMapSummary }
  | { available: false; reason: 'character-not-found' | 'no-catalogue-selection' | 'resource-persistence-unavailable'; message?: string }

export async function getCharacterMapSummary(worldId: string, characterId: string): Promise<CharacterMapSummaryResult> {
  const assembly = await assembleCharacter(worldId, characterId)
  if (!assembly.available) {
    return { available: false, reason: assembly.reason, ...('message' in assembly ? { message: assembly.message } : {}) } as CharacterMapSummaryResult
  }

  const derived = await deriveFromAssembledCharacter(assembly, worldId, undefined, undefined)
  if (derived.available) {
    return { available: true, summary: projectCharacterMapSummary(assembly.blueprint, derived.derived) }
  }
  if (derived.reason === 'character-not-found' || derived.reason === 'resource-persistence-unavailable') {
    return { available: false, reason: derived.reason, message: 'message' in derived ? derived.message : undefined }
  }
  // Unconfigured / broken rules: identity and saved health are still true.
  return {
    available: true,
    summary: projectCharacterMapSummary(assembly.blueprint, null, {
      reason: derived.reason,
      message: 'message' in derived && derived.message ? derived.message : 'Rules details are not available for this character.'
    })
  }
}
