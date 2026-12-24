# Character live sync

Saved character state (HP, resources, rests, inventory/equipment, spell slots,
notes, ability scores, choices, progression, portrait/identity, encounter
conditions, ownership) is kept in step across the full-page sheet, floating
sheets, other tabs and other accounts without reloading. It synchronizes
**saved data only** — never tabs, scroll, selection, open inspectors or
navigation.

## Shape

```
write route ──► save helper commits ──► markCharacterChanged(id, domain)
                                            │  (collected per request)
             handler finishes (ok OR throws) ▼
                               publishCharacterChange  (one event per character)
                                            │
     for each stream that WATCHES that character: revalidate access, then send
                                            ▼
        `character` {characterId, domains, rev, bootId, originId}   ← a hint, no data
                                            │
                     view re-reads assembly + derived + actions (authoritative)
```

* `server/utils/character-change-scope.ts` — AsyncLocalStorage scope.
  `defineCharacterWriteHandler` replaces `defineEventHandler` on every write
  route; the persistence helpers (`saveCharacter*`, the atomic resource
  writers) call `markCharacterChanged` **after** their write returns, so an
  event can only describe committed data and any writer reached through an
  unexpected path (combat damaging a *target*, a cast spending a slot) is
  covered. A rest therefore publishes **one** event, after its last write —
  also when it fails part-way, because the committed part is still a change.
  `tests/server/character-write-route-coverage.test.ts` fails if a write route
  under `characters/[characterId]/` forgets the wrapper.
* `server/utils/character-sync-bridge.ts` — in-process client map, same shape
  as the roll/inventory-transfer bridges.
* `GET /api/worlds/:id/characters/stream` — one SSE connection per World per
  browser profile (the tab holding the Web Lock; other tabs poll, see Limits). Connecting needs only `world.read` and grants nothing.
* `POST /api/worlds/:id/characters/stream/watch` — names the characters a
  stream wants; each id passes the normal character read check. Ids the caller
  may not read are simply absent from `accepted` (same answer as "does not
  exist").
* `app/lib/characters/live-sync-registry.ts` — shared client registry (one
  `EventSource` per world, union of watched ids, reconnect/heartbeat/backoff).
* `app/lib/characters/live-sync.ts` — pure ordering rules (coordinator +
  draft reconciliation); `app/composables/useCharacterLiveSync.ts` binds a view.

## Guarantees

* **Fresh reads.** Events carry no values. The view calls the ordinary
  authorized read routes (`cache: 'no-store'`). Directus's response cache is
  purged by its own writes; resources are read and written through Postgres.
* **Coalescing.** Signals within 80 ms (max wait 400 ms) become one read; a
  signal during a read triggers one more read afterwards.
* **No stale overwrite.** A read that overlapped one of the view's own writes
  is discarded and re-run; nothing is applied after unmount.
* **No double application.** Every write carries a per-view random
  `x-eldra-sync-origin`; the view skips events carrying its own id (the
  mutation response already applied that change). Other views — even in the
  same tab — have different ids and refresh.
* **Settled results.** Snapshot responses are applied together in one tick; a
  rest swaps health and derived values together.
* **Recovery.** After any reconnect, tab-visible, `online`, server restart,
  or a silent socket (70 s without the 25 s heartbeat) every view re-reads.
  A CLOSED `EventSource` (browser gave up after a 401/403) is reopened with
  backoff.
* **Local work is preserved.** Remote refreshes only replace a slice whose
  saved value changed. A Notes field with an unsaved edit that now disagrees
  with a newer saved note is kept, flagged, and never saved over implicitly;
  the user chooses "Use their version" or "Keep mine". Tabs, scroll, drawers
  and floating-window placement are untouched.

## Authorization

* Delivery is per watching stream, and **revalidated on every delivery**: the
  recipient's Principal is rebuilt from the stores (no cookie replay) and the
  character's visibility record re-read. A watcher that no longer passes gets
  one `access-lost` and is dropped; the view clears the character's data.
  The visibility memo is dropped on every publish so an ownership change takes
  effect on the very next delivery.
* **Session validation (not just permissions).** Delivery rechecks the
  *account's* permissions, which says nothing about whether the *session* the
  stream authenticated with is still valid. `server/utils/stream-session.ts`
  re-asks that, with the same stores the request path uses but none of its side
  effects (no cookie is written, no refresh token is consumed):

  | Session kind | Check | Detection |
  | --- | --- | --- |
  | Eldra OIDC (`eldra_oidc_session`) | `eldra_sessions` row revoked / expired / unknown; account not active | sweep ≤ 15 s (measured 13 s) |
  | Local (`eldra_local_session`, password recovery) | `eldra_local_sessions` row revoked / expired, or issued under an older `reset_generation`; account not active | sweep ≤ 15 s (unit-tested; the collection does not exist in the disposable fixture, so not exercised live) |
  | Legacy Directus cookies | `GET /users/me` with the access token captured at connect | see below |

  A 15 s sweep (also the keep-alive) validates the session and every watched
  character, and **every delivery re-validates if the last verdict is older
  than 10 s**, so a cached principal cannot keep an event stream alive for
  longer than that window (≤ 10 s of staleness on an event burst, ≤ 15 s idle).
  A `revoked` verdict sends `access-lost {scope:'session'}`, ends the stream
  and the client halts instead of reconnecting with rejected credentials.
* **Legacy Directus sessions cannot be revoked faster than their access token
  lives.** Verified against Directus 11.12: after `/auth/logout` the *same
  access token still answers 200 on `/users/me` until its 15-minute TTL*, and
  only the refresh token is dead. The request path has the identical property,
  and a stream may not probe the refresh token (that rotates it out from under
  the browser). So for this kind: a rejected/expired access token answers
  `refresh` → the server sends `reconnect` and ends the stream; the browser
  reconnects through normal authentication, which refreshes or is refused with
  401 (after 3 refusals the client stops retrying and each view reads
  authoritatively once). Worst case for a refresh-token-only revocation is
  therefore the access-token TTL, never "indefinite".
* **Logout is immediate and server-enforced.** The logout route ends every
  stream that authenticated with a credential the logout request presented
  (hashed keys, in-process), in addition to the client closing its own stream.
  Measured: logging out from "another tab" ended the first tab's stream in
  11 ms. A legacy stream whose token rotated since it connected is not matched
  by key (it falls back to the access-token bound above).
* A stream older than 10 minutes is closed so the browser reconnects through
  full authentication.
* Party membership or token visibility grants nothing: only the read check
  above does.

## Write concurrency (what is and is not guaranteed)

Client sync does **not** fix write races.

| Path | Guarantee |
| --- | --- |
| Resource expend/restore/rest recovery | Single atomic SQL statement (unchanged). Concurrent spends never exceed max; verified. |
| HP: damage/heal/temp HP/hit die/rests (`recovery`), direct `PUT health`, combat damage to a target | Read-modify-write through Directus REST (no compare-and-set). **Serialized per character in-process** (`character-write-lock.ts`). Verified: 12 simultaneous hits → exactly −12; the same sequence unserialized lost updates on the real backend (11 vs 0). |
| Spell slots (cast, rest reset, `PUT spellcasting`) | Same in-process serialization. |
| Rest | Three stores written in sequence (slots → resources → HP) under the character's lock, announced once at the end. Not a database transaction: a failure part-way leaves the committed part. |
| `PUT health / inventory / spellcasting / notes` **with `base`** | Three-way merge **inside the lock** (below): unchanged fields never overwrite newer server values; a field both sides changed differently → `409`, nothing written. |
| Same four `PUT`s **without `base`** (legacy) | Unchanged: whole-record replace from the client's copy, last write wins. Kept only so older clients keep working. |

### The optional `base` field (stale whole-record writes)

`PUT .../health|inventory|spellcasting|notes` accept an optional `base`: the
record the client was looking at when it edited. The body otherwise keeps its
existing shape, so an old client that omits it behaves exactly as before and a
server that predates it ignores it.

With `base`, under the per-character lock the server reads the stored record
(`server`) and, per field (health scalars, note fields, spell-slot levels) or
per item (`instanceId` for inventory items and spells):

* client did not change it (`next == base`) → keep `server`;
* only the client changed it (`server == base`) → take `next`;
* both ended on the same value → fine;
* otherwise → **409** `{code:'character-write-conflict', conflicts:[…], current}`
  and nothing is written. A client that tried to opt in with an unreadable
  `base` gets `400`, never a silent fall back to last-write-wins.

The response carries the merged record. The Sheet applies it (health, notes)
or re-reads (inventory, spellcasting) when another writer's change was folded
in, and re-reads after a 409 while restoring its optimistic copy. The only
in-repo client of these four routes is the V2 Sheet (`useCharacterMutations`,
`CharacterSheetView`); it sends `base` on every call.

Pure merge rules: `app/lib/characters/stale-merge.ts`. Item-level granularity:
two people changing *different fields of the same inventory item* conflict
(409), as do removing an item someone else edited and editing one someone else
removed.

Not covered: the legacy `entities/:id/sheet/*` routes (old Sheet), progression
plan application and character creation, which write these blocks directly and
do not take the lock. Notes keep their per-field draft conflict UI; the server
merge is the backstop for the race before the live update arrives.

The in-process lock covers the deployed topology (one server process). Making
it durable across processes needs a Postgres advisory lock held for the whole
operation or a revision column with a conditional `UPDATE`; both are
persistence decisions, not made here.

## Limits

* **Single instance.** The client map is process memory, like the roll, chat,
  map and inventory bridges. An event published by instance A is invisible to
  streams on instance B. Running more than one instance needs a shared
  transport (and the lock above).
* **Connections per browser profile (HTTP/1.1: six per host).** Every tab holds
  the roll and chat streams (2). The character stream is held by **one tab per
  profile and World**: the tab that owns the Web Lock
  `eldra-character-stream:<worldId>`. Every other tab holds *no* character
  connection and instead re-reads its sheet every 5 s while visible (hidden
  tabs do not poll; they resync when shown). Leadership passes to a waiting tab
  when the leader closes, leaves the sheet, or stays hidden for 20 s (a
  returning tab re-queues; it does not steal the stream). Measured over
  HTTP/1.1 with two visible tabs of one profile: ordinary reads 43–49 ms,
  writes 189–341 ms, character state live in both, rolls and chat shown exactly
  once per tab (one stored roll), closing the leader moved the stream to the
  other tab, leaving/returning to the sheet left 0/1 character streams.
  Budget: `2 × tabs + 1`. **Remaining limit:** three visible tabs of one
  profile are six roll/chat connections, which exhausts HTTP/1.1 by themselves
  (measured: ordinary requests stall) — this predates live sync and is not
  addressed. The map page adds a maps stream per tab. A follower's data is up
  to ~5 s old (the leader's is immediate). Web Locks needs a secure context
  (https or localhost); without it every tab opens its own stream (the earlier
  behaviour, which starves at two visible tabs on HTTP/1.1). Production HTTP/2
  was not verified and is not relied on.
* Closing a view releases its subscription: leaving the sheet by client-side
  navigation 3× left 0 live character streams off the sheet and exactly 1 on it
  each time; the watch set stays `["<id>"]` (no duplicates); closing a floating
  window aborts the stream when it was the last view.
* Membership/role changes do not emit events; they take effect at the next
  character event or the 25 s sweep.
* Session revocation latency: see Authorization. Eldra/local sessions ≤ 15 s;
  legacy Directus sessions are bounded by the access-token TTL (15 min) because
  Directus itself keeps honouring that token; own logout is immediate.
* Encounter conditions are announced to every combatant; the sheet re-reads
  its encounter view on a `conditions` hint.
* Free-typed same-field conflicts exist only where a field is edited as text
  (Notes). HP edits in the live sheet are intent-based (Damage/Heal/Temp HP),
  so they cannot conflict as drafts. `CharacterRecoveryPanel.vue` (a free-typed
  HP field) is unused on disk and was left untouched.

## Rollout

No schema change, no new env var, role, grant, dependency or Directus
permission. Deploy the application; nothing else. (`ELDRA_RESOURCE_DB_URL`
keeps its existing role; the new lock is in-process.)
