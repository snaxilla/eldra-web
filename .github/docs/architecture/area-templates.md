# Quick Overlays / Area Templates

Shared, gameplay-time circle and rectangle footprints on a map ("Quick Overlays" in the UI).
No spell, targeting, damage, movement-cost, expiry or concentration logic: an overlay is only a
labelled, coloured footprint with real-world dimensions.

## Storage
- Ordinary `scene_layer_objects` rows, `object_type = 'area-template'`. **No new collection, no schema change.**
- The layer stack has a content type `effects` ("Area Effects"). Stacks that predate it get one added
  in memory (below the topmost tokens layer); it is persisted on the next structural stack write.
  Nothing is migrated eagerly.
- Access goes only through `server/utils/map-area-templates.ts` and
  `server/api/worlds/[id]/maps/[mapId]/area-templates/**`. The generic `layer-objects` routes refuse to
  create/patch/delete the type and omit it from listings (regression test:
  `tests/server/api/area-templates-generic-routes.test.ts`).

## Dimensions and recalibration
- Stored in **metres**: `radiusMeters` (circles; always a radius, the UI shows the diameter beside it) or
  `widthMeters` + `heightMeters` (rectangles). The centre is canonical map coordinates (original-image pixels).
- The footprint in map units is derived: `metres / scale.metersPerUnit`, using the map's saved scale
  (the same one Measure uses; calibration is never duplicated). **Recalibrating the map therefore resizes
  every overlay consistently with no rewrite** - the stored metres never change.
- `displayUnit` is a display preference only.
- No valid scale: create is refused (409 `scale-required`), the menu entry is disabled with
  "Set the map's scale first", and no area is guessed. A stale scale gives 409 `scale-stale`.
- Bounds: footprint at least 4 map units and at most 2x the longest map side. Caps: 200 per map, 40 per Player per map.
- Works on tiled and untiled maps (all geometry is canonical coordinates).

## Permissions
- Players create and manage their own overlays on any map they can read; Owner/GM manage all.
  Creating grants no Build or layer-management rights. Players are placed on the topmost readable,
  unlocked `effects` layer; only Owner/GM may name a layer.
- Visibility `world` (everyone who can read the map) or `private` (creator + Owner/GM). Unreadable
  overlays return the same 404 as missing ones and disclose no label, geometry or creator.
- The creator account id is stored in `properties.createdByAccountId` and never returned; clients get
  `mine` / `canManage` booleans only. Shape and creator never change on edit.
- Removing an overlay changes nothing else (no character, token or spell resource).

## Realtime
New broadcast scope `area-templates` on the existing map-visibility SSE stream; other scopes and
catch-up also reload overlays. Reads bypass the Directus cache (`fresh`), as map tokens do.

## Interaction
Right-click map -> Add Quick Overlay... -> Circle / Rectangle -> compact editor -> Place (at the original
right-click point), or Play Actions -> Add Quick Overlay... -> click a point. Only the outline is a hit
target (the interior never captures drags, so panning and tokens stay reachable; overlaps go through the
overlap chooser). Click selects, drag moves (no snapping), handles resize with live dimensions; one write
per gesture; Escape/cancel restores. Right-click an overlay: Edit, Hide/Reveal, Remove Overlay.

## Rollout
No schema, config, env or credential change. Deploy the app; `scene_layer_objects` must already exist.

## Availability
Add Quick Overlay is in the Play right-click menu and the Play Actions menu (viewer picks the point).
Only the Build toolbar's Add... list is Build-restricted (the toolbar is Build UI).

## Limitations / deferred
- Real-device touch and the browser's native long-press were not verified (emulated touch only; the
  long-press `contextmenu` event was dispatched by the test).
- The 16px outline hit band can absorb drags on small on-screen circles: a manager's drag from the band
  moves the overlay instead of panning (Players always pan). Tokens inside remain reachable.
- Follow-up: touch needs a discoverable way to clear the selection (an empty-map tap does not deselect in
  Play, matching other objects; there is no Escape key on touch). While selected, the centre Move handle
  takes touches at the overlay's centre.
- Touch handle size comes from the Leaflet icon size, never a CSS `scale` (that multiplied Leaflet's
  positioning transform; regression test in `area-template-handles-touch.test.ts`).
- Deferred: cones, lines, spell presets, rules reading, expiry/concentration.
