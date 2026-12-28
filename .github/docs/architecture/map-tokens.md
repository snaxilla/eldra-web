# Map tokens and the Party rail

A token is a **placement** of a source record on one map. It is not the
character or the enemy, and nothing done to a token changes its source.

## Where things live

| Concern | Location |
| --- | --- |
| Rules shared by client and server | `app/lib/eldra/map-token.ts` |
| Service (every permission decision) | `server/utils/map-tokens.ts` |
| Storage (`map_tokens`, through Directus only) | `server/utils/map-token-store.ts` |
| Routes | `server/api/worlds/[id]/maps/[mapId]/tokens/**`, `party-rail.get.ts` |
| Layer membership | the existing layer stack, content type `tokens` |
| Client state | `app/composables/useMapTokens.ts` |
| UI | `app/components/world/map/MapPartyRail.vue`, `MapAddTokenPanel.vue`, `MapTokenControls.vue` |

`map_tokens` is written only through Directus, so its response cache is purged.
Do not write it with raw SQL.

Token reads also carry a unique filter clause so they always miss that cache.
Purging is not enough: a list that was in flight during a delete can be cached
afterwards and keep returning the deleted token until the next write. Do not
remove the clause. Each read leaves one unused cache entry until the next write
or the Directus cache TTL.

## Identity

`slot_key` is unique in the database:

- `<map>:character:<entity>`: one token per character per map. Placing again
  repositions it, including under concurrent requests.
- `<map>:enemy:<ref>:<copy>`: any number of independent copies.

## Who may see and do what

Read order: map, then layer, then token.

- World Owner/GM: everything.
- Anyone else needs a readable layer. They always see their own character's
  token. Another character's token needs token visibility `world` **and** a
  readable source. An enemy token needs token visibility `world` only.
- Players never receive an enemy's source (title, summary, stat block, notes).
  A revealed enemy shows the token's own name and portrait. The default name is
  the source title, so rename it **before** revealing if the name is secret.
- A Player may place, move, resize and remove a token only for a character they
  own, may control, and that has an active Campaign placement. This is checked
  on every request.
- Only the Owner/GM renames, hides or reveals a token, adds enemies, or chooses
  the destination layer. Enemies start private unless added as visible.
- A locked layer refuses placement, movement and resizing.
- Artwork is served by the token's own `art` route, under the same read check.

## Concurrency

There is no version check or edit lock. What holds:

- **A move never creates a token.** It updates by id, so a drag released after
  the token was deleted is refused. Only an explicit placement creates one, and
  the database keeps a character at one token per map.
- **Permissions are checked on every request**: control, layer visibility and
  layer lock. The check and the write are not one transaction, so a lock or
  revocation committed in the milliseconds between them does not stop that one
  write.
- **Positions are last-write-wins** between people allowed to move the token.
- **A held drag is cancelled**, with a message and no write, once fresh data
  shows the token deleted or moved, its layer locked or hidden, or the viewer's
  control gone. Token and layer changes are pushed (one application instance
  only). Ownership and Campaign changes are not: they arrive with the 30-second
  refresh, or the server refuses the release.
- If a move by someone else has not reached the dragging client when they
  release, the release overwrites it.

## Layers

New maps get a `Tokens` layer above pins and below labels. A stored stack with
no token layer gets one on top, in memory, and it is persisted by the next
stack write.

## Deploying

Run **before** deploying the application:

```
DIRECTUS_URL=... DIRECTUS_TOKEN=... node scripts/directus/create-map-tokens-schema.mjs
```

The script is additive and safe to repeat. It creates one collection,
`map_tokens`.

- No new environment variable, database role or SQL grant. Verified with the
  app holding only `eldra_map_stack_writer` and
  `eldra_campaign_placement_writer`, granted exactly as their provisioning
  scripts do; neither role can read `map_tokens`.
- The service token needs create/read/update/delete on `map_tokens`. An admin
  token already has it.
- Token routes need the layer stack storage (`ELDRA_MAP_STACK_DB_URL`, see
  `map-layer-stack-rollout.md`) and fail closed with 503 without it.
- The Party rail and Player placement use Campaign placement
  (`ELDRA_CAMPAIGN_PLACEMENT_DB_URL`).

## Rolling back

Older code ignores `map_tokens` and skips `tokens` rows in `map_stack_layers`,
so tokens disappear and nothing else changes. One hazard: if older code
**deletes a layer** on a map, it also deletes that map's token layer rows. After
redeploying, those tokens fall back to the topmost remaining token layer, so a
custom token layer's GM-only audience and lock are lost. A token's own
visibility is kept, but a visible token that was only hidden by its layer would
reappear. Before rolling back, hide such tokens individually.

## Context menus and Locate

One shared menu (`MapContextMenu.vue`) and one pure action model
(`app/lib/eldra/map-context-menu.ts`) serve the empty map, map objects and Party
portraits. The model only decides which actions are *offered*; every write still
goes through the existing endpoints, which do their own authorization.

- **Open it**: right-click the map canvas, a pin or a token; right-click a Party
  portrait; the toolbar **Actions** button (empty-map menu at the middle of the
  uncovered map); a portrait's **⋯** button; the Menu key or Shift+F10 on a
  focused marker; a long-press on touch.
- **Empty map, Play**: Add Combatant… (GM; the existing enemy picker, token placed
  at the clicked point), Place Character… and Locate Player…
- **Empty map, Build**: Add Pin, Add Text / Label, Add Image Overlay, Start Road
  (the clicked point becomes the first vertex; while drafting it reads Add Road
  Point Here). These call the existing tool handlers.
- **Object**: Inspect, Open Sheet / Read More (only when the token's `source`
  carries links, so a redacted enemy shows neither), Hide/Reveal, Remove
  (names the token and asks to confirm), and in Build Edit/Move. Overlapping
  objects go through the existing overlap chooser, which then opens the menu.
- **Locate**: re-loads the map's tokens, then focuses the token with the existing
  focus path (usable-workspace centring, readable zoom) and highlights it briefly
  (static ring under reduced motion). An unplaced or unauthorised placement shows
  "Not placed on this map". A token layer hidden only by the viewer's own toggle
  is restored with a notice; shared audience is never changed.
- Locate centres even a token on a map edge: the existing focus padding
  (`focusBoundsPaddingPx`) now also reaches one container width/height past the
  edge, horizontally and vertically. As before it is dropped when the user
  pans or zooms, and the ordinary bounds are re-installed when that gesture
  ends.
- A menu is closed when the map or mode changes, and its target is re-checked
  before any action runs.

Known baseline: map pages log "Hydration completed but contains mismatches."
once on load. It is identical at commit 4487d09 (before the context menus), for
GM and Player, tiled and untiled, so it is not introduced by this feature.

Deferred: Measure, Notes, Locate across maps, Delete for non-token objects, a
right-click that selects an unselected overlay, any Battle mode.

## Not implemented

No grid, movement budget, turns, collision, HP or status, fog or vision.

## Enemy health, stat blocks and floating windows

### Catalogue access versus encounter-private information
The Enemies catalogue (`enemies.get.ts`) is readable by any world reader. That is
unchanged and is source-definition data. What is private to the GM is *this
placement*: its current/temp/max HP, its stat-block panel on the token and its roll
buttons. Those come only from the Owner/GM routes under
`tokens/[tokenId]/` (`statblock`, `health`), all `Cache-Control: private, no-store`.
Player token payloads never carry health.

### Per-placement health
Additive `map_tokens` fields: `max_hp`, `current_hp`, `temp_hp`, `hp_revision`,
`hp_request_ids`. Enemy placements copy max HP from the source once, at placement
time. A source update never changes an existing instance; hide/reveal/move never
touch health. A source with no usable HP leaves the fields blank (no fabricated
value); the GM can start it from the stat block or enter a max.
Rules live in `app/lib/eldra/map-token-health.ts`.

**Existing placements** keep null health (uninitialized) until the GM uses
"Start at N" or sets a max. Nothing is initialized silently.

### Concurrency and retry durability
Where state lives: `current_hp`, `temp_hp`, `max_hp`, `hp_revision` and
`hp_request_ids` (the last 16 operation ids) are columns of the SAME `map_tokens`
row and change in ONE `PATCH`, so there is no separate persistence step that can
tear. Nothing about a retry is held in memory; an application restart between a
successful write and its retry is safe (verified over real HTTP, and in the
integration test by reloading the service module).

- A write that lands but whose response is lost: the retry carries the same
  `requestId`, finds it in `hp_request_ids`, and returns the current state with
  `applied: false`. HP changes once.
- A write that never reaches Directus: nothing changed, the id was not recorded,
  the retry applies once.
- Bound: only the last 16 ids are remembered. A retry of an operation that has
  since been pushed out by 16 newer ones on the same token would apply again. The
  client retries immediately (one retry, same id), so this is not reachable in
  practice, but it is the exact guarantee.

Directus REST cannot compare-and-set (measured: a batch PATCH filtered on revision
let 12 of 12 same-revision writers win). So read-modify-write is serialized by a
per-token in-process lock, which is sufficient for the single-application-instance
deployment this document already assumes. `hp_revision` is a best-effort guard that
refuses a writer working from a stale read, and absolute edits (`set-*`) may carry
`expectedRevision` and get 409 if stale. Two app instances would NOT be serialized
against each other; that needs a database-level compare-and-set (a new role and
URL), deliberately not built.

### Enemy rolls
Only explicit 5etools tags are read: attack = `{@atk}` plus `{@hit N}` (1d20±N),
damage = strict `{@damage NdM±K}`. Rolls are GM `custom` rolls labelled with the
token and action, with a private/table audience choice. They are not server-validated
enemy actions. Multiattack, saves and prose get no buttons.

### Floating windows
`useFloatingWindows` (registry) + `FloatingWindow(Host).vue`: move, resize, minimize,
raise, viewport clamp, keyboard (arrows move, Shift+arrows resize, Escape minimizes).
Geometry/minimized state only is stored in localStorage, keyed by account, world and
window identity. Protected content is closed on logout, account change or a
401/403/404, including while a window sits idle: while any window is open the host
re-reads `/api/auth/me` every 15 s and on tab focus, and probes each window's own
read (the sheet's assembly, or the enemy token's GM-only health). The PC window embeds `CharacterSheetView` (`embedded`), reusing the
canonical sheet and its write authorization. "Open Character Sheet" is offered only
when the token's `source.canEditSheet` is true (owner or manager; unlike `canMove`
it does not depend on Campaign placement); reading someone else's sheet stays with
"Open Sheet Page". Every sheet write is still authorized by its own route.
A contained sheet's inspector (bottom sheet) sizes to the window, and Escape closes
an open inspector before it minimizes the window. The roll stream is one
reference-counted connection per World (`app/lib/rolls/shared-stream.ts`), so a
window does not open a second one. Two views of one character (window and full page
in another tab) share state through the server; neither pushes to the other, so a
change made in one shows in the other on reload/reopen, as with two full-page tabs.

### Schema requirements
Run `node scripts/directus/alter-map-tokens-enemy-health.mjs` (or `bootstrap.mjs`)
BEFORE deploying the app, since enemy placement writes include these fields. All
five are on `map_tokens`, additive and nullable-or-defaulted:

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `max_hp` | integer | null | This placement's own maximum. Null = not initialized |
| `current_hp` | integer | null | Current HP. Null = not initialized |
| `temp_hp` | integer | 0 | Temporary HP |
| `hp_revision` | integer | 0 | Bumped by every applied change; stale-writer guard |
| `hp_request_ids` | json | null | Last 16 applied operation ids (retry dedupe) |

Existing placements keep null health until the GM initializes them.
`create-map-tokens-schema.mjs` carries the same fields, so a fresh install and the
alter script converge.

### Known limits
- **PC views reload to sync.** A Character Sheet in a floating window and the same
  sheet in the full page (another tab) share state through the server. Neither
  pushes changes to the other; a change shows after reload or reopen.
- **Dedupe memory is 16 operations.** Enemy-health dedupe keeps the last 16
  operation ids per token; a retry of an older operation would apply again.
- **One app instance.** Health read-modify-write is serialized in-process, so the
  guarantee holds for a single application instance only.

### Rollback
The five health columns are backward-compatible: older code ignores them, so health
becomes invisible and nothing breaks. That does NOT make a rollback harmless: the
token and layer hazards in "Rolling back" above still apply, and older code also
loses the GM stat-block and floating-window features. Do not treat a rollback as
unconditionally safe; read that section first.

### Follow-ups
- **Live PC-state synchronization** between simultaneously open views of one
  character (and across tabs). Not implemented; it needs a design (push channel vs.
  refetch-on-focus) before any code.

## Production bug-fix pass: Player toolbar, pin art, destinations, gallery picks

- **Player toolbar.** Layers and Actions show only to viewers who can manage maps or are Owner/GM (`showManagerMapTools`); Measure shows for everyone. Players keep Place Character / Locate / Quick Overlay / Encounter in the empty-map menu: Menu key or Shift+F10 on the focused map (opens at the view's centre and asks the Player to pick a spot), and a 550 ms touch long-press (iOS Safari fires no `contextmenu`). Only controls are hidden; endpoints still authorize. The Player initiative-tracker facelift remains deferred.
- **Pin Reveal/Hide in Play.** `toggle-pin-visibility` in the pin menu (managers only). Reveal follows the pin's saved linked-reveal setting (ON: confirmation listing direct targets; OFF: pin only); Hide posts `gm-only` and never touches linked content. The confirmation/result live in `MapPinRevealDialog.vue` when the Pin editor is closed.
- **Effective pin destination.** The pin's own `linked_map_id` wins; otherwise the article's `location_core.linkedMapId` (`effectiveLinkedMap`, `server/utils/map-pins.ts`). Open Map, the Edit Pin hint, and linked reveal all use it; `linkedMapSource` says which. A restricted article map is stripped from what a Player receives. The editor omits `linkedMapId` from a save unless the viewer changed it.
- **Pin art -> article.** When a pin with a linked article gets its own image and the article has no image (entity or block), the article's `entities.image` is filled once (`seedArticleArtworkFromPin`). Never overwrites, never copies back. Needs `world.entity.edit`; the file must be an image of the same World.
- **Maps gallery pick.** Choosing an image from the Media Gallery sends `existingFileId`; the map points at that file instead of uploading a second copy.
