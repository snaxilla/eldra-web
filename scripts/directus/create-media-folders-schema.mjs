// Unified Gallery Pass 2 -- World-scoped Media Gallery folders.
//
// Creates a new, application-owned `media_folders` collection and a new
// `directus_files.folder_ref` field. Directus's own built-in folder system
// (`directus_folders`, `directus_files.folder`) is deliberately NOT used
// here -- see .github/docs/architecture/unified-media-gallery-plan.md §3
// for the reasoning: nothing in this codebase's World-scoped authorization
// model (requireCapability/can()) has any way to attach World ownership to
// a `directus_folders` row, so adopting it would mean building a parallel
// scoping layer for a Directus-native collection this app does not
// otherwise touch. `folder_ref` is a new, app-owned field name (NOT
// Directus's own system `folder` column) specifically to avoid any
// ambiguity with Directus's native folder UI/behavior, which this app does
// not use.
//
// Schema:
//   media_folders: id (auto PK), world_id (integer, required -- same
//     per-World integer-FK convention as every other per-World collection:
//     world_rules_config.world_id, world_presentation_settings.world_id),
//     parent_folder_id (integer, nullable self-reference -- one level of
//     nesting is the stated use case, but a self-reference costs nothing
//     extra to support deeper nesting; app-level depth validation lives in
//     server/utils/media-folders.ts, not the schema), name (string,
//     required), created_at (timestamp, required).
//   directus_files.folder_ref (integer, nullable FK to media_folders.id).
//     NULL = root/unfiled, matching today's implicit "everything is root"
//     behavior with zero migration needed for existing files -- every
//     existing file keeps folder_ref: null until a GM explicitly files it
//     into a folder.
//
// No formal Directus `/relations` registration (matching this codebase's
// own established convention -- plain integer FK fields without the
// Directus-native relational UI, same as map_pins.map_id,
// scene_layer_objects.map_id, etc.) -- ownership/depth/cycle validation is
// enforced in application code (server/utils/media-folders.ts), not at the
// database layer.
//
// Additive and idempotent: every collection/field is created only if
// missing, so this is safe to run on every deploy via bootstrap.mjs. No
// existing file or folder data is touched.

const DIRECTUS_URL =
  process.env.DIRECTUS_URL ||
  process.env.NUXT_PUBLIC_DIRECTUS_URL ||
  'https://directus.theledouxs.com'

const DIRECTUS_TOKEN =
  process.env.DIRECTUS_SCHEMA_TOKEN ||
  process.env.DIRECTUS_TOKEN ||
  process.env.NUXT_DIRECTUS_TOKEN ||
  process.env.NITRO_DIRECTUS_TOKEN ||
  ''

const COLLECTION = 'media_folders'
const FILES_COLLECTION = 'directus_files'
const FILES_FIELD = 'folder_ref'

if (!DIRECTUS_TOKEN) {
  console.error('Missing Directus token for schema migration.')
  process.exit(1)
}

async function dx(path, options = {}) {
  const res = await fetch(`${DIRECTUS_URL.replace(/\/$/, '')}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${DIRECTUS_TOKEN}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  })

  const text = await res.text()
  let json = null

  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }

  if (!res.ok) {
    const message = typeof json === 'string' ? json : JSON.stringify(json)
    throw new Error(`${res.status} ${res.statusText}: ${message}`)
  }

  return json
}

async function collectionNames() {
  const res = await dx('/collections')
  return new Set(
    (Array.isArray(res?.data) ? res.data : [])
      .map((row) => String(row?.collection || '').trim())
      .filter(Boolean)
  )
}

async function ensureCollection(collection, options = {}) {
  const names = await collectionNames()

  if (names.has(collection)) {
    console.log(`Collection exists: ${collection}`)
    return
  }

  const body = {
    collection,
    meta: {
      collection,
      icon: options.icon || 'folder',
      note: options.note || null,
      display_template: options.displayTemplate || null,
      hidden: false,
      singleton: false,
      accountability: 'all'
    },
    schema: {
      name: collection
    }
  }

  await dx('/collections', {
    method: 'POST',
    body: JSON.stringify(body)
  })

  console.log(`Created collection: ${collection}`)
}

async function fieldNames(collection) {
  const res = await dx(`/fields/${collection}`)

  return new Set(
    (Array.isArray(res?.data) ? res.data : [])
      .map((row) => String(row?.field || '').trim())
      .filter(Boolean)
  )
}

async function ensureField(collection, fieldDef) {
  const names = await fieldNames(collection)

  if (names.has(fieldDef.field)) {
    console.log(`Field exists: ${collection}.${fieldDef.field}`)
    return
  }

  await dx(`/fields/${collection}`, {
    method: 'POST',
    body: JSON.stringify(fieldDef)
  })

  console.log(`Created field: ${collection}.${fieldDef.field}`)
}

let sort = 1

function baseMeta(collection, field, interfaceName, note, extra = {}) {
  return {
    collection,
    field,
    interface: interfaceName,
    display: 'raw',
    hidden: false,
    readonly: false,
    sort: sort++,
    width: extra.width || 'half',
    note: note || null,
    required: extra.required === true
  }
}

function integerField(collection, field, options = {}) {
  return {
    field,
    type: 'integer',
    meta: baseMeta(collection, field, 'input', options.note, {
      required: options.required,
      width: options.width
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'integer',
      is_nullable: options.required ? false : true,
      default_value: options.defaultValue ?? null
    }
  }
}

function stringField(collection, field, options = {}) {
  return {
    field,
    type: 'string',
    meta: baseMeta(collection, field, options.interface || 'input', options.note, {
      required: options.required,
      width: options.width
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'character varying',
      max_length: options.maxLength || 255,
      is_nullable: options.required ? false : true,
      default_value: options.defaultValue ?? null
    }
  }
}

function timestampField(collection, field, options = {}) {
  return {
    field,
    type: 'timestamp',
    meta: baseMeta(collection, field, 'datetime', options.note, {
      required: options.required,
      width: options.width
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'timestamp with time zone',
      is_nullable: options.required ? false : true,
      default_value: options.defaultValue ?? null
    }
  }
}

async function createSchema() {
  await ensureCollection(COLLECTION, {
    icon: 'folder',
    note: 'World-scoped Media Gallery folders (Unified Gallery Pass 2). One level of nesting is the stated use case; parent_folder_id self-references to support deeper nesting without a schema change. Folder deletion/reparenting are NOT implemented by the application yet.',
    displayTemplate: '{{name}}'
  })

  // worlds.id is a Directus integer primary key (same convention as
  // world_rules_config.world_id, world_presentation_settings.world_id).
  await ensureField(COLLECTION, integerField(COLLECTION, 'world_id', {
    required: true,
    note: 'worlds.id. Every folder belongs to exactly one World; cross-World folder access is rejected in application code (server/utils/media-folders.ts).'
  }))

  await ensureField(COLLECTION, integerField(COLLECTION, 'parent_folder_id', {
    note: 'media_folders.id, nullable self-reference. NULL = a top-level folder under "All Media". Depth/cycle validation is enforced in application code, not the database.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'name', {
    required: true,
    maxLength: 255,
    note: 'Display name. Uniqueness among siblings (same world_id + parent_folder_id) is enforced in application code, not a database constraint.'
  }))

  await ensureField(COLLECTION, timestampField(COLLECTION, 'created_at', { required: true }))

  console.log('media_folders schema is ready.')

  // directus_files.folder_ref -- see this script's own header for why this
  // is a new, app-owned field name rather than Directus's native `folder`
  // system column.
  await ensureField(FILES_COLLECTION, integerField(FILES_COLLECTION, FILES_FIELD, {
    note: 'media_folders.id. NULL = root/unfiled (every file uploaded before this field existed, and every file never explicitly filed, stays NULL -- no backfill, no behavior change until a GM explicitly moves a file into a folder). NOT Directus\'s own system `folder` field -- deliberately a new, app-owned column.'
  }))

  console.log('directus_files.folder_ref field is ready.')
}

createSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
