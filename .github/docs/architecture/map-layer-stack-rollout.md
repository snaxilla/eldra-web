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

## Ordered steps (all manual, against the real instance)

1. **Schema** (additive, idempotent; creates only `map_layer_stacks` and
   `map_layers`):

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
   GRANT SELECT, INSERT, UPDATE, DELETE ON map_layers TO eldra_map_stack_writer;
   ```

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
