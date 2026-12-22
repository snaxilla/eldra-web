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
