// Map Layer Stack schema, declared once. Pure data (no side effects on
// import) -- imported by create-map-layer-stack-schema.mjs.
//
// TWO collections. Neither copies a Pin, Label, Road or Overlay: `members`
// only NAMES objects that keep living in map_pins / scene_layer_objects.
//
//   map_layer_stacks  one row per map that has ever had a structural stack
//                     edit. `revision` is the optimistic-concurrency witness
//                     for structural edits (create/delete/reorder layers,
//                     reparent/reorder objects). Absence of a row is legal
//                     and means "the default stack" (see
//                     app/lib/eldra/map-layer-stack.ts) -- an existing map
//                     renders exactly as before and nothing is migrated.
//   map_stack_layers        one row per authored layer. `layer_key` is the stable
//                     layer id (legacy default layers reuse the old bucket
//                     ids so scene_layer_objects.layer_id and
//                     maps.layer_visibility keys keep their meaning).
//                     `position` is bottom -> top.
//
// Uniqueness is a DATABASE guarantee via single-column unique keys (the
// Fields API cannot declare composite constraints): map_layer_stacks.map_id
// is unique, map_stack_layers.identity_key = `${map_id}:${layer_key}` is unique.
// Two simultaneous "first edit" requests therefore cannot create two stacks
// or two copies of a default layer.
//
// NAME COLLISION (why `map_stack_layers`, not `map_layers`): production already
// has an unrelated, populated legacy `map_layers` collection (id, map, name,
// sort, visibility; `map_markers.layer` is a foreign key to it). Provisioning
// into that table was impossible (it cannot gain NOT NULL columns once it has
// rows, and its own NOT NULL `map` column is not part of a stack layer) and
// sharing it would let legacy readers interpret stack rows -- and vice versa
// -- with a different `visibility` meaning. The stack therefore owns a
// dedicated table and NEVER reads, writes, alters or grants on `map_layers`.
//
// These tables are written ONLY by server/utils/map-layer-stack-atomic.ts
// (raw SQL, one transaction per mutation, row-locked on the stack row) and
// READ through the same pool so Directus's response cache can never serve a
// pre-write picture -- see that module's header.

export const MAP_LAYER_STACK_COLLECTIONS = [
  {
    collection: 'map_layer_stacks',
    icon: 'layers',
    displayTemplate: '{{map_id}} (rev {{revision}})',
    note: 'Per-map layer stack header + optimistic-concurrency revision. See app/lib/eldra/map-layer-stack.ts.',
    fields: [
      { field: 'map_id', type: 'uuid', required: true, unique: true, note: 'maps.id. One stack per map.' },
      { field: 'revision', type: 'integer', required: true, defaultValue: 0, note: 'Bumped by every structural edit.' },
      { field: 'created_at', type: 'timestamp', required: true },
      { field: 'updated_at', type: 'timestamp', required: true }
    ]
  },
  {
    collection: 'map_stack_layers',
    icon: 'stacks',
    displayTemplate: '{{name}} ({{content_type}})',
    note: 'One authored map layer. Holds objects of exactly one content type. `members` names objects; it never copies them.',
    fields: [
      { field: 'map_id', type: 'uuid', required: true, indexed: true },
      { field: 'layer_key', type: 'string', required: true, maxLength: 80, note: 'Stable layer id. Legacy defaults: pins, image-overlays, roads, labels.' },
      { field: 'identity_key', type: 'string', required: true, unique: true, maxLength: 160, note: 'map_id:layer_key. Unique.' },
      { field: 'name', type: 'string', required: true, maxLength: 120 },
      { field: 'content_type', type: 'string', required: true, maxLength: 40, note: 'pins | image-overlays | roads | labels' },
      { field: 'position', type: 'integer', required: true, note: 'Bottom -> top draw order within the map.' },
      { field: 'locked', type: 'boolean', required: true, defaultValue: false },
      { field: 'opacity', type: 'float', required: true, defaultValue: 1 },
      { field: 'members', type: 'json', note: 'Ordered object ids, bottom -> top.' },
      { field: 'created_at', type: 'timestamp', required: true },
      { field: 'updated_at', type: 'timestamp', required: true }
    ]
  }
]
