// Shapes of the encounter view that the SERVER builds per viewer
// (server/utils/encounter-view.ts) and the CLIENT renders (the roster window,
// the Character Sheet's Join/Leave + Conditions panel). One definition, so the
// two cannot drift. Pure types: no runtime code.
import type { EncounterStatus } from './encounter'

export type EncounterConditionView = {
  id: string
  conditionId: string
  label: string
  duration: number | null
  source?: string
}

export type EncounterCombatantView = {
  combatantId: string
  kind: 'character' | 'enemy'
  // Character Sheet compatibility (the sheet's Join/Leave/Conditions panel).
  characterId: string
  characterTitle: string
  name: string
  initiative: number | null
  isCurrentTurn: boolean
  portraitUrl: string
  conditions: EncounterConditionView[]
  // Locate is available only for a token on the encounter map the viewer may
  // see; `tokenId` is '' otherwise. No other map's identity is ever exposed.
  locatable: boolean
  tokenId: string
  canOpenSheet: boolean
  canOpenStatBlock: boolean
  canSubmitInitiative: boolean
  // Managers only.
  hidden?: boolean
  removedFromMap?: boolean
  // The character record itself no longer exists (deleted). The combatant is
  // kept so the turn is never disturbed; the GM removes it explicitly.
  sourceMissing?: boolean
  initiativeFromRoll?: boolean
}

export type EncounterConditionOption = { id: string; label: string }

export type EncounterView = {
  id: string
  title: string
  status: EncounterStatus
  round: number
  published: boolean
  canManage: boolean
  viewDigest: string
  turnNote: 'gm-resolving' | null
  turnOrder: EncounterCombatantView[]
  unset: EncounterCombatantView[]
  // turnOrder + unset, for the sheet's membership checks.
  combatants: EncounterCombatantView[]
  currentCombatant: EncounterCombatantView | null
  // Managers only.
  nextCombatant: EncounterCombatantView | null
  availableConditions: EncounterConditionOption[]
  // False when the World's rules package does not define initiative: the UI
  // explains that rolling is unavailable instead of issuing failing calls.
  rollingAvailable: boolean
  // Managers only.
  revision?: number
  mapId?: string | null
  gmTitle?: string
  publicTitle?: string | null
}

export type EncounterViewResult =
  | { available: true; encounter: EncounterView }
  | { available: false; reason: 'encounter-not-found' }
