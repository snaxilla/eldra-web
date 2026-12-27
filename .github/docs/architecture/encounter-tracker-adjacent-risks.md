# Adjacent risks found while building the encounter tracker (not fixed here)

Recorded separately on purpose: these are unrelated to the tracker's scope and each needs its own decision.

## Entity authorization
- `server/api/worlds/[id]/relationships/targets.get.ts` and the legacy `/api/entities/*` routes
  (`server/api/entities/index.get.ts`, `[id].get.ts`) perform no world or visibility check for entity types other
  than encounters (encounters were excluded explicitly). Any signed-in account can enumerate or read other entity
  types through them.
- Generic entity routes rely on each caller's `mayReadRecord`; there is no single choke point.

## Enemy health
- `writeTokenHealthGuarded` (token health writes) uses a Directus filtered PATCH that is not strictly atomic, so two
  concurrent damage requests can in principle interleave.

## Character deletion
- Deleting a character does not rewrite encounter revisions (append-only). The roster flags the combatant
  `sourceMissing` and the GM removes it. See `server/utils/character-deletion.ts`.

## Realtime
- The in-process SSE bridges (map, rolls, character sync) assume a single app instance.
