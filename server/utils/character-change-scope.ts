// Character change scope -- the single place a COMMITTED character write is
// turned into a live "this character changed" invalidation.
//
// WHY THIS LIVES BELOW THE ROUTES. Every character mutation, whichever
// route or helper performs it, ends in one of a small set of persistence
// functions (saveCharacterHealth/Inventory/Spellcasting/Notes/AbilityScores/
// RulesChoices/Progression and the atomic resource writers). Those call
// `markCharacterChanged` AFTER their own write has returned, so an
// invalidation can only ever describe a write that already committed -- and
// a writer reached through an unexpected path (the combat route damaging a
// TARGET character, a cast spending a slot, a progression confirm) is
// covered without that route having to remember anything.
//
// WHY A SCOPE. A route may commit several writes for one user action (a
// Long Rest resets slots, then resources, then HP). Publishing after each
// would let a watching view refresh onto a half-finished rest. A write
// route runs inside `runWithCharacterChangeScope`, marks accumulate, and
// ONE event per character is published when the handler finishes -- success
// OR failure (a rest that fails after its first write has still changed the
// character, and watchers must be told). Marks made outside any scope
// (scripts, a future caller) publish immediately.
//
// The scope also carries the opaque `x-eldra-sync-origin` header a view
// attaches to its own writes, so that view can recognise (and not re-apply)
// the event its own mutation caused. The value is a random per-view id, not
// an identity and not trusted for anything but "skip my own echo".

import { AsyncLocalStorage } from 'node:async_hooks'
import { defineEventHandler, type EventHandlerRequest, type H3Event } from 'h3'

export type CharacterChangeDomain =
  | 'health' | 'resources' | 'inventory' | 'spellcasting' | 'notes' | 'abilities'
  | 'choices' | 'progression' | 'identity' | 'access' | 'conditions' | 'deleted'

export const SYNC_ORIGIN_HEADER = 'x-eldra-sync-origin'

type Scope = {
  originId: string | null
  marks: Map<string, Set<CharacterChangeDomain>>
}

export type CharacterChangePublisher = (change: {
  characterId: string
  domains: CharacterChangeDomain[]
  originId: string | null
}) => void | Promise<void>

const storage = new AsyncLocalStorage<Scope>()

let publisherOverride: CharacterChangePublisher | null = null

// Tests inject a recorder here; production resolves the real bridge lazily
// (a dynamic import keeps this module free of the bridge's heavy
// authorization imports, which themselves import the save helpers that
// import this file).
export function __setCharacterChangePublisherForTesting(publisher: CharacterChangePublisher | null) {
  publisherOverride = publisher
}

async function publish(change: Parameters<CharacterChangePublisher>[0]) {
  try {
    if (publisherOverride) {
      await publisherOverride(change)
      return
    }
    const bridge = await import('./character-sync-bridge')
    await bridge.publishCharacterChange(change)
  } catch (error) {
    // Realtime is a convenience layer over already-committed data; a
    // failure to notify must never fail (or reorder) the write itself.
    console.error('[character-sync] failed to publish a character change:', error)
  }
}

function normalizeOrigin(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : ''
  return /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : null
}

export function markCharacterChanged(characterId: string | number, domain: CharacterChangeDomain): void {
  const id = String(characterId ?? '').trim()
  if (!id) return

  const scope = storage.getStore()
  if (scope) {
    const domains = scope.marks.get(id) ?? new Set<CharacterChangeDomain>()
    domains.add(domain)
    scope.marks.set(id, domains)
    return
  }

  void publish({ characterId: id, domains: [domain], originId: null })
}

export async function runWithCharacterChangeScope<T>(origin: unknown, fn: () => Promise<T>): Promise<T> {
  const scope: Scope = { originId: normalizeOrigin(origin), marks: new Map() }
  try {
    return await storage.run(scope, fn)
  } finally {
    for (const [characterId, domains] of scope.marks) {
      void publish({ characterId, domains: [...domains], originId: scope.originId })
    }
  }
}

// Drop-in for `defineEventHandler` on every route that writes character
// state. tests/server/character-write-route-coverage.test.ts fails if a
// write route under characters/[characterId]/ uses neither this nor an
// explicit, documented exclusion.
export function defineCharacterWriteHandler<T = unknown>(
  handler: (event: H3Event<EventHandlerRequest>) => T | Promise<T>
) {
  return defineEventHandler((event) => {
    // Read the header straight off the Node request (what h3's
    // getRequestHeader does) but tolerate an event without one: route unit
    // tests drive handlers with hand-built events that have no `node` at all.
    const raw = event.node?.req?.headers?.[SYNC_ORIGIN_HEADER]
    return runWithCharacterChangeScope(Array.isArray(raw) ? raw[0] : raw, async () => handler(event))
  })
}
