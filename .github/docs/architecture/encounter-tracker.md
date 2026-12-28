# Encounter roster and initiative tracker

A lightweight **tracker**: who is in an encounter, their initiative, the round, whose turn it is. It never
restricts movement, actions, rolls or anything else, and it automates no combat rule. Reuses the floating
windows, token context menu, Locate, sheets/stat blocks and the World map SSE stream.

## Model (`app/lib/encounters/encounter.ts`, pure)

- Status: `preparing → running ⇄ paused → ended`; `ended → reopen` (to `paused` if a turn exists, else `preparing`).
  Pause/Resume is distinct from Reopen. End never touches health.
- A combatant has an opaque id (`cmb_…`), a dedupe key (`character:<id>` | `token:<id>`), a label snapshot, an
  optional initiative and conditions. The turn is tracked **by combatant identity**.
- Order is the **saved array order** restricted to combatants with an initiative. Manual move never changes
  numbers; a first initiative is placed at its sorted position; "Sort by initiative" is a deliberate command.
- Removing the current combatant passes the turn on (wrapping starts the next round). Previous at the start of
  a round goes to the last combatant of the previous round; it is a no-op in round 1.

## Persistence (`server/utils/encounter-persistence.ts`, `encounter-active-slot.ts`)

- Append-only `encounter_revisions` Directus collection; the current state is the highest revision.
  `revision_key` (`<encounter>:<n>`) is UNIQUE (one writer per revision). `request_key` (`<encounter>:<requestId>`)
  is UNIQUE and nullable, with a `request_fingerprint` (sha256 of account + canonical op), so a request id
  reused for a different operation or by a different account fails, and ids are scoped per encounter.
- `expectedRevision` is required from managers; Players send `expectedView` (a digest of what they were shown;
  they are never given a revision). Set-initiative, remove and reorder are not commutative: a stale one is 409
  with the fresh view. A repeated Add of a present combatant is a no-op success; a stale Add of an absent one
  is 409 (never resurrects).
- A retry after a lost response, including after an app restart, replays by `request_key` and never advances twice.
- Round, current turn and order commit in one revision row.
- The legacy `encounter_state` block is read-only: it is adopted as revision 0 (conditions, round and current
  turn kept, order frozen) and the first write creates revision 1. Nothing writes the legacy block any more.
- Reads bypass the Directus response cache with a per-call unique `_neq` clause.
- One active encounter per World: `encounter_active_slots.slot_key` (`world:<id>`) is UNIQUE. It is taken by
  INSERT before the start/reopen revision commits and released on end/delete. A slot can be reclaimed only if its
  holder is neither running nor paused AND the row is older than 30 s.

### Growth and retention (deferred)
Revisions are **not pruned**: roughly one row per command (a few hundred bytes to a few KB; an hour-long fight is
on the order of hundreds of rows). End/archive preserves them; permanent deletion is not offered. A future
retention/checkpoint design must preserve (a) the latest state and (b) the `request_key` dedupe window.

## Authorization and visibility

- Management = `world.session.run` (held by both Owner and GM; verified in the integration suite).
- Encounter entities are created `private`. "Show to Players" requires an explicit public title; Start never
  publishes. The entity title is synced to the public title on publish and the GM title on unpublish.
- Streams are revalidated at DELIVERY, not just at connect: before any signal is sent the recipient's current
  membership and management rights are rebuilt from the stores (`resolvePrincipalForAccountId`, memoized ~1 s, the
  same pattern as `character-sync-bridge.ts`). A removed member gets one `access-lost` event and the stream is
  ended (the client does not reconnect); a demoted GM stops receiving manager-only signals and gets one bare
  "re-read" signal. Membership routes (role change, removal) trigger an immediate re-check of that World's
  streams; a 10 s sweep also validates the session and enforces a 10 min maximum age; logout ends the stream.
  The client clears the roster on `access-lost` and re-checks its floating windows.
- Every read is per viewer (`mayViewEncounter`): managers always; others only if published AND the entity is
  readable. List, search, generic entity routes, relationship targets and the legacy `/api/entities/*` routes
  exclude or 404 encounters for non-managers; generic PATCH/PUT/DELETE refuse encounter entities.
- Players receive a projection: only visible combatants (PC readable by them; enemy only if its token is in their
  token list), no revision, no map id, no GM title, no hidden counts or gaps. If the current turn is hidden, no
  row is current and `turnNote = 'gm-resolving'`.
- A Player may set/roll initiative only for a PC they control and only while unset; the GM may override.

## Hidden turns: what is and is not protected
Protected: names, ids, rows, numbering gaps, revision counters. **Not** protected: timing (a long pause on
"GM resolving actions" implies a hidden actor) and the round counter. Hidden-only changes broadcast to managers
only (`audience: 'managers'`); Players are invalidated only when `publicProjectionDigest` changes. The audience
is decided at SSE connect time, so a role change mid-stream is applied on reconnect.

## Player turn strip (presentation only)

Players do not get the floating roster. `EncounterTurnStrip.vue` is a compact strip along
the top of the map: the authoritative round, the current actor ("Acting now"), and the
upcoming visible combatants, with a bounded, scrollable upcoming area. Owner/GM (anyone with
`canManage` from the server, never platform-admin status or the Play/Build toggle) keep the full
roster window.

- **Model.** `app/lib/encounters/turn-strip.ts` (`buildTurnStripModel`) is a pure function of the
  per-viewer `EncounterView`. It does not sort, advance or compute a round: `turnOrder` is the
  server's saved order, `round` is the stored counter, `isCurrentTurn` marks the actor.
- **Next round.** The wrapped preview is the visible combatants who already acted this round,
  shown once, after a "Next round" boundary. The boundary is emitted only while a *visible*
  actor is current and only between visible rows. A hidden current turn shows the neutral
  `gm-resolving` state: no actor, no sequence, no boundary, nothing that depends on a hidden slot.
- **One entry point.** `useEncounterTracker.present()` is used by Map actions, the publication
  notice, Bring Players and `?encounter=`; it returns `roster` for a manager and `strip` for
  everyone else. Closing the strip is remembered; nothing re-opens it on its own (a reload
  restores one that was open, never an ended encounter).
- **Realtime.** The strip adds no stream: it attaches to the tracker, which the map page's one
  World stream feeds.
- **Outage vs denial.** A read with no HTTP answer or a 5xx keeps the last state and shows
  "Reconnecting…". An authoritative 401/403/404 clears the strip and its protected content at
  once (a list 401/403 resets the tracker; a 404/403 on the encounter drops it). An idle strip is
  also covered by the existing authorization sweep (`FloatingWindowHost.recheckAccess`: every 15 s,
  on focus and on tab-visible), which calls `tracker.verifyAccess()` while a strip is open, so a
  membership removed while the Player is idle clears it without a signal or a reload.
- **Touch.** Under a coarse pointer every interactive strip target is at least 44 × 44 px
  (`pointer-coarse:`); the portrait art stays smaller inside its target.
- **Rolling.** The Roll button appears only when the World's rules package defines an
  `initiative` role (`rollingAvailable`). The roll is the existing `initiative-roll` route, so
  authorization, the single roll event and the stale-view guard are unchanged; the Player sees
  "Rolled N" in the strip and the number joins the order for everyone. Packages without initiative
  stay manual-entry only.
- **Announcements.** One polite live region carries a single public sentence ("Round 3.
  Aria is acting now." / "GM resolving actions."), so consecutive hidden turns say nothing new.
- **Limits.** Unchanged from the section above: the public round counter still advances during a
  hidden turn, and timing can still let a determined player infer that something unseen is
  happening. The strip makes no claim of complete secrecy.
- **Scope.** The compact replacement applies to the **map workspace** only. The standalone
  `/worlds/:id/encounters` and `/worlds/:id/encounters/:encounterId` pages are unchanged and still
  render the roster component for every viewer; moving them is a later pass.

## Initiative rolls (`server/utils/encounter-initiative.ts`)
Server-owned roll through `createCustomRollEvent` (`1d20±mod`); the roller is the principal, `encounterId` is
server-stamped, metadata is `{ purpose, requestId }` only. The modifier comes from the rules package's
`initiative` semantic role (D&D 5e 2024 binds `value:ability.dex.mod` as of package **0.21.17**); an enemy uses
the statblock Dex modifier under the same binding. **A package without the role is manual-only** (422 with a
clear message); there is no D&D fallback. A hidden or missing enemy roll is forced Private with the neutral
label "Initiative". A retry finds its own roll by requestId and reuses it; the result is linked server-side in
the same revision commit (no client-supplied roll id).

## Legacy encounters and the active-encounter limit
A live encounter from before this update (v1 block, revision 0) holds no slot, so the database cannot see it.
The application therefore never lets it be silently superseded:
- Starting or reopening any encounter is refused (`legacy-conflict`) while a legacy live encounter exists in the World.
- If more than one encounter is live (two legacy, or a legacy plus the slot holder), every one of them accepts only
  **End** until the GM resolves it explicitly. Nothing is ended, reset or overwritten for them; the legacy block is never rewritten.
- The GM's roster shows a banner naming the other live encounters; the list marks `legacy: true` (GM only).
- A legacy encounter that is the only live one adopts normally: its first write takes the slot (unique insert),
  concurrent first writes produce exactly one revision.

## Deletion and orphaned rows
Permanent deletion of an encounter is **deferred**: the generic delete route refuses encounters (409). End = archive;
ended encounters and their revisions are kept. If an encounter entity is removed outside the app, its revision
and slot rows cannot expose anything (every read loads the entity first and 404s without it; lists and view
builders never touch orphaned revisions) and cannot block the World (a slot whose entity is gone is treated as
inactive and is reclaimed after the 30 s stale window). A purge/retention design is a separate task.

## API compatibility (what changed from the first encounter API, and why)
Removed or changed contracts, with every in-repo caller adapted:
| Old contract | Now | Why |
|---|---|---|
| `GET /encounters/:id` open to any signed-in user | needs `world.read` plus per-viewer visibility; 404 otherwise | it leaked GM-only encounters (a security fix) |
| `POST /encounters { title }` gated by `world.character.edit_any` | `{ title, mapId }`, gated by `world.session.run` | one map per encounter; Owner and GM both hold it |
| actions gated by `edit_any` | `world.session.run`; Players may only set initiative for a PC they control, once | preparation is GM-only |
| actions had no concurrency guard | require `requestId`, and `expectedRevision` (managers) / `expectedView` (Players); stale -> 409 with the fresh view | exactly-once retries, no lost updates |
| `join` auto-rolled `1d20+Dex` | adds the combatant with no initiative (`join { initiative }` still honoured) | rolling is a server-owned, package-bound, audited action |
| status `active`/`ended` | `preparing`/`running`/`paused`/`ended` | pause and explicit reopen |
| `turnOrder` held every combatant, `initiative: number` | `turnOrder` = those with an initiative, `unset` = the rest, `initiative: number \| null` | manual order, unset state |
| `leave`, `set-initiative { characterId }`, `advance`, `previous`, `end`, condition actions | all still accepted (characterId or combatantId) | sheet compatibility |
| response `{ ok, encounter }` | same, plus `replayed`, `changed` | additive |
| `encounter_state` block as the store | read-only; adopted as revision 0 | append-only revisions |
| `DELETE` of an encounter entity | refused (409) | deletion/purge deferred |
| generic entity routes for `entity_type=encounter` | list/search/detail hidden from non-managers; PATCH/PUT refused | titles and state must not leak or be edited around the writer |
The Character Sheet's Join/Leave/Conditions panel (`useCharacterMutations.ts`, `useCharacterSheet.ts`,
`CharacterEncounterPanel.vue`) and both encounter pages were adapted; they exercise the same writer, covered by an
HTTP-level run (join, apply/remove condition, leave) in the acceptance pass. No other in-repo caller exists.
Unavoidable: any external script that omits `requestId`/`expectedRevision` or relies on auto-rolled join will fail.

## Rollout (in this order)
1. **Read-only inventory and conflict assessment**: `node scripts/directus/inventory-encounters.mjs` against production.
   It reports encounters per World and every World with more than one live legacy encounter. Tell those GMs; the app
   will not end anything for them.
2. **Additive schema and service permissions**: `node scripts/directus/create-encounter-revisions-schema.mjs` (or
   `bootstrap.mjs`). Then verify item-level read/create/update/delete for the service token on `encounter_revisions`
   and `encounter_active_slots` (a created collection is not automatically writable). No new env var, DB URL or role.
3. **Application deployment.**
4. **Optional initiative package**: publish `eldra.rules.dnd5e-2024@0.21.17` (`publish-rules-package.mjs`/`packages:sync`)
   and activate it per World. Without it the tracker works with manual initiative and the UI says rolling is unavailable.

## Rollback
The revision store is canonical once a write happens, so **older code reading the obsolete `encounter_state` block is
not automatically safe**: encounters created after the deploy have no legacy block; adopted encounters keep a
frozen, stale pre-adoption block; the old code ignores the revision store, the slot table and the new
authorization. To roll back safely: (1) have every GM End their live encounters first; (2) redeploy the old
application; (3) leave `encounter_revisions` and `encounter_active_slots` in place (additive, harmless, and needed again on
roll-forward); (4) expect encounters worked on after the deploy to show their pre-deploy state in the old UI. Prefer
fixing forward. There is no feature flag.

## Limits
- SSE bus is in-process (single app instance), same as the rest of the map stream.
- A roll orphaned by a stale commit stays in the roll log; a retry reuses it.
- Legacy-adopted live encounters can leave two "active" encounters until one is ended.
- Deleted characters stay as `sourceMissing` combatants until the GM removes them (turn never disturbed).
