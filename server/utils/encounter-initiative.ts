// Initiative rolling for the encounter tracker.
//
// A server-owned path THROUGH the existing Roll Service (roll-events.ts):
// the roll is attributed to the real roller, has an audience (Private/Table),
// is broadcast on the roll stream (so dice animate), and is persisted as an
// ordinary roll event. What it adds is that the SERVER decides everything
// that matters about an initiative roll:
//
//  - WHO may roll: the GM for anyone; a Player only for a PC they control and
//    only while its initiative is unset (enforced by the canonical writer in
//    encounter-actions.ts BEFORE this module rolls anything).
//  - WHAT is rolled: 1d20 plus a modifier read server-side -- never accepted
//    from the client. The modifier is resolved through the active Rules
//    Package's `initiative` SEMANTIC ROLE (app/lib/rules/types.ts). A package
//    that does not bind it supports MANUAL ENTRY only: nothing here assumes
//    D&D initiative. (The dnd5e-2024 package binds it to the Dexterity
//    modifier in manifest.json.)
//  - HOW it is linked: the roll event id and total are recorded on the
//    combatant by the same revision commit that sets the initiative. There is
//    no client-supplied "link": a client cannot point a combatant at a roll,
//    claim a total, or tag a roll with an encounter after the fact. The roll's
//    encounter id, actor and purpose are stamped here.
//
// HIDDEN ENEMIES: an enemy whose token is not `world`-visible is rolled
// PRIVATE regardless of the requested audience, with a neutral label, and no
// roll event ever carries its combatant id or name. A Table roll therefore
// cannot leak a hidden participant through the roll tray, label or metadata.
//
// IDEMPOTENT: the roll event is stamped with the requestId. A retry (after a
// lost response or an app restart) finds its own earlier roll and REUSES it
// instead of rolling again.
//
// This module never automates an attack, a target, damage, or an action.

import type { RollVisibility } from '../../app/lib/rolls/types'
import { recordOf, rowsOf, type DxList } from './encounter-rows'
import type { StoredCombatant } from '../../app/lib/encounters/encounter'
import type { Principal } from './authorization'
import { getDerivedCharacter } from './character-derived'
import { directusServiceRequest } from './directus'
import {
  applyEncounterCommand, type CommandFailure, type CommandResult, type RolledInitiative
} from './encounter-actions'
import { loadEnemyDetail } from './enemy-detail'
import { readTokenRowFresh } from './map-token-store'
import { createCustomRollEvent } from './roll-events'
import { getWorldRuntime } from './world-runtime-service'

export const INITIATIVE_ROLL_PURPOSE = 'encounter-initiative'

const unsupported = (): CommandFailure => ({
  ok: false, status: 422, code: 'invalid',
  message: "This world's rules package does not define initiative. Enter it manually."
})

type ByCategory = Record<string, Array<{ id: string; value?: unknown }> | undefined>

function numberFor(byCategory: ByCategory, id: string): number | undefined {
  for (const entries of Object.values(byCategory)) {
    const entry = entries?.find((candidate) => candidate.id === id)
    if (entry) return typeof entry.value === 'number' ? entry.value : undefined
  }
  return undefined
}

// The initiative modifier for a combatant, or a failure meaning "manual only".
export async function resolveInitiativeModifier(worldId: string, combatant: StoredCombatant): Promise<{ modifier: number } | CommandFailure> {
  const runtime = await getWorldRuntime(worldId)
  if (!runtime.configured || !runtime.ok) return unsupported()
  const definition = runtime.runtime.registry.getBySemanticRole('initiative')
  if (!definition) return unsupported()

  if (combatant.kind === 'character') {
    const derived = await getDerivedCharacter(worldId, combatant.ref)
    if (!derived.available) return unsupported()
    const value = numberFor(derived.derived.byCategory as ByCategory, definition.id)
    return value === undefined ? unsupported() : { modifier: Math.trunc(value) }
  }

  // Enemy copy: the Dexterity modifier of its source statblock (server-side;
  // gated by the same package binding above).
  const token = await readTokenRowFresh(combatant.ref)
  if (!token) return { ok: false, status: 422, code: 'invalid', message: 'That enemy is no longer on the map.' }
  const detail = await loadEnemyDetail(worldId, token.sourceRef)
  const dex = Number((detail?.statblock as Record<string, unknown> | null | undefined)?.dex_score)
  if (!Number.isFinite(dex)) return unsupported()
  return { modifier: Math.floor((dex - 10) / 2) }
}

function expressionFor(modifier: number): string {
  return modifier === 0 ? '1d20' : `1d20${modifier > 0 ? '+' : '-'}${Math.abs(modifier)}`
}

// A roll this same request already made (lost response / restart): reuse it.
async function findExistingRoll(
  encounterId: string, rollerUserId: string, requestId: string
): Promise<{ id: string; total: number; visibility: RollVisibility } | null> {
  const res: DxList = await directusServiceRequest('/items/roll_events', {
    method: 'GET',
    query: {
      filter: { _and: [{ encounter_id: { _eq: Number(encounterId) } }, { roller_user_id: { _eq: rollerUserId } }] },
      sort: '-created_at',
      limit: 50,
      fields: 'id,total,visibility,metadata'
    }
  })
  const row = rowsOf(res).find((r) => {
    const metadata = recordOf(r.metadata)
    return metadata?.purpose === INITIATIVE_ROLL_PURPOSE && metadata?.requestId === requestId
  })
  return row ? { id: String(row.id), total: Number(row.total), visibility: row.visibility === 'table' ? 'table' : 'private' } : null
}

export type InitiativeRollInput = {
  requestId: string
  combatantId: string
  visibility: RollVisibility
  expectedRevision?: number
  expectedView?: string
}

export async function rollEncounterInitiative(
  principal: Principal,
  worldId: string,
  encounterId: string,
  input: InitiativeRollInput
): Promise<CommandResult> {
  return applyEncounterCommand(principal, worldId, encounterId, {
    requestId: input.requestId,
    expectedRevision: input.expectedRevision,
    expectedView: input.expectedView,
    op: { type: 'roll-initiative', combatantId: input.combatantId, visibility: input.visibility },
    rollInitiative: async ({ combatantId, state }): Promise<RolledInitiative | CommandFailure> => {
      const combatant = state.combatants.find((c) => c.id === combatantId)!

      const existing = await findExistingRoll(encounterId, principal.accountId, input.requestId)
      let visibility: RollVisibility = input.visibility
      let hiddenEnemy = false

      if (combatant.kind === 'enemy') {
        const token = await readTokenRowFresh(combatant.ref)
        // A missing token or a non-world-visible one is HIDDEN: private roll,
        // neutral label, nothing identifying in the event.
        hiddenEnemy = !token || token.visibility !== 'world'
        if (hiddenEnemy) visibility = 'private'
      }

      if (existing) {
        return { initiative: existing.total, rollEventId: existing.id, roll: { id: existing.id, total: existing.total, visibility: existing.visibility } }
      }

      const resolved = await resolveInitiativeModifier(worldId, combatant)
      if ('ok' in resolved) return resolved

      const label = combatant.kind === 'enemy' && !hiddenEnemy ? `${combatant.label || 'Enemy'} Initiative` : 'Initiative'
      const event = await createCustomRollEvent({
        worldId,
        // The authenticated principal, never a request field.
        rollerUserId: principal.accountId,
        actorCharacterId: combatant.kind === 'character' ? combatant.ref : null,
        encounterId,
        expression: expressionFor(resolved.modifier),
        label,
        visibility,
        metadata: { purpose: INITIATIVE_ROLL_PURPOSE, requestId: input.requestId }
      })
      return { initiative: event.total, rollEventId: event.id, roll: { id: event.id, total: event.total, visibility: event.visibility } }
    }
  })
}
