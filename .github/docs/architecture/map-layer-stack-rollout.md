# Map Layer Stack — rollout requirements

> ## ⚠ ROLLBACK CAVEAT — READ FIRST
>
> **Older (pre-layer-stack) code does NOT enforce the new custom-layer
> audiences.** It places objects by the stored `scene_layer_objects.layer_id`,
> which is only the creation-time hint. After objects have been moved between
> layers, an object moved from a shared layer into a GM-only custom layer would
> be treated as shared again, and GM-only layer names/ordering are ignored.
> Do not roll the code back on a map that uses custom layers or moved objects
> without first hiding those objects individually (object-level visibility) or
> moving them back. Reverting is only safe for maps that never used custom
> layers.

**Order matters: provision schema, role/grants and runtime configuration BEFORE
deploying the new code.** Once the new code is live, map content routes
(`layer-stack`, `layer-objects`, `map-pins`, overlay/asset authorization) FAIL
CLOSED with a 503 whenever stack storage is missing, unconfigured or
unreachable — they never fall back to the legacy default stack, because a
persisted stack carries private layers and ordering the defaults would discard.
Only a *successful* read that finds no stack row for a map ("this map has never
had a persisted stack") renders the legacy default stack.

Nothing here is run automatically. Do NOT use the generic "deploy, then
bootstrap" sequence for this release.

## Pre-existing `map_layers` (legacy) — do not touch

Production already has a populated, unrelated `map_layers` collection
(`id, map, name, sort, visibility`; `map_markers.layer` is a foreign key to
it). The stack deliberately does **not** use it: its NOT NULL `map` column is
not part of a stack layer, a populated table cannot gain NOT NULL columns, and
sharing it would let two consumers read each other's rows under different
`visibility` meanings. Stack layers live in the dedicated `map_stack_layers`
table; `map_layers` is never read, written, altered or granted by this feature.

If an *earlier build* of the schema script was ever run against production it
will have failed while adding `map_id` (NOT NULL on a populated table) and may
have left extra, unused columns on `map_layers`. They are inert; do not drop
them as part of this rollout. Read-only check:

```
SELECT column_name FROM information_schema.columns
 WHERE table_name = 'map_layers' ORDER BY ordinal_position;
-- legacy shape: id, map, name, sort, visibility
```

## Diagnosing a 503 from the stack routes

The server logs one sanitized line per failure, e.g.
`[map-layer-stack] persistence ensure failed errorName=Error sqlState=23502 table=map_layers column=map`
— operation, SQLSTATE (or network errno) and the schema object named. It never
logs the connection string, credentials, SQL parameters, the driver's message
or `detail`, or any layer/object/request content. Clients only ever receive the
static 503.

## Ordered steps (all manual, against the real instance)

1. **Schema** (additive, idempotent; creates only `map_layer_stacks` and
   `map_stack_layers`; the script then verifies the live schema against its
   spec and exits non-zero on any mismatch):

   ```
   DIRECTUS_URL=<real Directus URL> DIRECTUS_TOKEN=<admin/schema token> \
     node scripts/directus/create-map-layer-stack-schema.mjs
   ```

   Targeted on purpose — it does not run the rest of `bootstrap.mjs`
   (which also lists this script and may be used instead if a full bootstrap
   is wanted anyway).

2. **Role and grants** — dry run first (default, makes no connection):

   ```
   node scripts/directus/create-eldra-map-stack-writer-role.mjs
   ```

   then apply:

   ```
   ELDRA_MAP_STACK_ADMIN_DB_URL=<postgres admin URL for the Directus database> \
   ELDRA_MAP_STACK_WRITER_PASSWORD=<new strong password> \
     node scripts/directus/create-eldra-map-stack-writer-role.mjs --confirm
   ```

   Exact grants (nothing else; no privilege on `maps`, `map_pins`,
   `scene_layer_objects` or any other table):

   ```
   GRANT CONNECT ON DATABASE <db> TO eldra_map_stack_writer;
   GRANT USAGE ON SCHEMA public TO eldra_map_stack_writer;
   GRANT SELECT, INSERT, UPDATE ON map_layer_stacks TO eldra_map_stack_writer;
   GRANT SELECT, INSERT, UPDATE, DELETE ON map_stack_layers TO eldra_map_stack_writer;
   ```

   The role is never granted anything on the pre-existing legacy `map_layers`
   table; if an earlier run of this script had granted it, the script revokes
   that grant.

3. **Runtime configuration** — the ONE new environment variable, set on the
   application service before (re)starting it:

   ```
   ELDRA_MAP_STACK_DB_URL=postgres://eldra_map_stack_writer:<password>@<host>:5432/<db>
   ```

   Required; there is no fallback. No other new ENV.

4. **Verify prerequisites before deploying** (read-only checks): the
   `world_map_pin_settings` collection exists (asset authorization reads it;
   `scripts/directus/create-world-map-pin-settings-schema.mjs`), and the
   `map_pins` visibility columns from earlier releases are present.

5. **Deploy the application.**

6. **Verify** on a real map: open Build → Layers; add a layer; reorder;
   add an overlay through the media picker; confirm a Player account sees only
   shared layers.

## Failure behaviour (what an operator will see)

| Condition | Result |
| --- | --- |
| `ELDRA_MAP_STACK_DB_URL` unset, tables missing, DB unreachable, query fails | 503 "Map layer stack storage is not configured / temporarily unavailable. Map content is withheld…" for stack, layer-objects, map-pins and overlay artwork. The Layers panel shows only that error. |
| Map has no stack row (read succeeded) | Legacy default stack (Image Overlays, Roads, Pins, Text / Labels over the Base Map). |
