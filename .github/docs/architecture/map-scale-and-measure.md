# Map scale and the personal measure tool

An informational ruler for World maps and battlemaps. It is not a rules
adjudicator: no grid, snapping, movement budget, collision or pathfinding.

## Representation

- **Canonical coordinate**: one pixel of the map's ORIGINAL image, x right,
  y down. Identical for tiled and untiled maps; the same space pins, roads,
  labels and tokens use. The renderer's `coordsFromLatLng` / `mapPointFor`
  convert to and from Leaflet.
- **Scale**: one uniform planar number, `metersPerUnit` (metres per canonical
  unit), plus `displayUnit` (`ft|m|km|mi`, display preference only) and the
  canonical extent at calibration time. It is not terrain, elevation or globe
  distance. Exact conversions: 1 ft = 0.3048 m, 1 mi = 1609.344 m.
- Bounds: `metersPerUnit` in [1e-6, 1e7]; calibration points at least 1 map
  unit apart. An uncalibrated map shows "Map scale not set" and measures in
  labelled map units; feet or metres are never invented.
- Code: `app/lib/eldra/map-scale.ts` (pure), `map-measure.ts` (state machines),
  `app/composables/useMapMeasure.ts`, `server/utils/map-scale.ts`.

## Personal, not shared

Rulers and unfinished calibrations live only in the viewer's browser. They are
never saved, never scene objects and never broadcast. Only the saved scale is
shared map config; it travels on the existing visibility-filtered
`GET /api/worlds/:id/maps` (there is no separate scale GET, so a hidden map's
scale is never reachable) and refreshes through the existing
`map-visibility-changed` realtime signal (payload: world and scope only).

## Writing the scale

`PUT|DELETE /api/worlds/:id/maps/:mapId/scale`, gated by `world.map.edit`
(Owner/GM and Worldbuilder) with a 404 on World/map mismatch. Only the four
scale fields are written.

- **Authoritative extent is server-side.** The server resolves the map's
  original-image size itself: a tiled map's `tile_original_width/height`, else
  the `width/height` Directus recorded for the map's `image_file` at upload.
  The size the client sends is only a claim: it must match (0.5% tolerance) or
  the save is a 409 `map-extent-mismatch`. Calibration points are validated
  against, and the stored extent is, the server's dimensions.
- **No verifiable size, no calibration**: 422 `map-extent-unavailable`.
- `expected` (the scale the editor saw, or null) is compared under a per-map
  in-process lock; a difference is a 409 `map-scale-conflict`. The lock covers a
  single server process, the current deployed topology.
- Known limitation: Directus records the file's stored pixel size, which does
  not account for EXIF rotation. The renderer and tiler use the same
  convention for tiled maps, so only a rotated-EXIF untiled upload could
  disagree; that save would be refused as a mismatch rather than mis-scaled.

## Schema and rollout

`scripts/directus/alter-maps-scale.mjs` (registered in `bootstrap.mjs`) adds four
nullable fields to `maps`: `scale_meters_per_unit` (decimal numeric(28,18);
Directus `float` is single precision), `scale_display_unit`,
`scale_extent_width`, `scale_extent_height`. Additive and idempotent; no data
is backfilled, nothing is altered or dropped.

**Order: schema first, then the application.**

1. Run `node scripts/directus/alter-maps-scale.mjs` (or `bootstrap.mjs`)
   against the real `DIRECTUS_URL` / `DIRECTUS_TOKEN`.
2. Deploy the application.
3. Verify: as an editor calibrate one map; as a Player confirm the scale is
   read and cannot be changed.

Why this order: `GET /api/worlds/:id/maps` names the scale fields. Verified on
Directus 11.12.0: a `fields=` request containing a field that does not exist
returns 403 ("no permission ... or it does not exist"), which fails the entire
map list. The NEW app against the UNMIGRATED schema therefore breaks every map
list, not just scale.

Compatibility and rollback:

- **Old app + migrated schema**: safe. The old app never names the new fields
  and the columns are nullable.
- **Rollback of the app**: safe with the schema left in place. Nothing in the
  old app depends on their absence.
- **Rollback of the schema**: not needed and not scripted. The fields can stay
  indefinitely. If removed by hand, the app version that reads them must be
  rolled back first, or the map list fails as above.

No new env var, role, grant, runtime DB URL, service or dependency.
