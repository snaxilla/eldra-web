// Creates the `world_map_pin_settings` collection (Map Pin Configuration
// pass -- see app/lib/eldra/map-pin-styles.ts's own header for the domain
// model).
//
// One row per World holding that World's editable Pin Types, Marker Styles
// (icon), and pin color palette -- each a stable-id option list. Additive
// and idempotent: every collection/field is created only if missing, so
// this is safe to run on every deploy (via scripts/directus/bootstrap.mjs).
//
// Absence of a row is legal and means "use the built-in defaults" (whose
// option ids are identical to the values already hardcoded/stored on
// existing map_pins rows, so nothing needs migrating). A row is only ever
// created on a GM's first real edit -- see
// server/utils/map-pin-settings.ts.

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

const COLLECTION = 'world_map_pin_settings'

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
      icon: options.icon || 'place',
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
      is_unique: options.unique === true,
      default_value: options.defaultValue ?? null
    }
  }
}

function jsonField(collection, field, options = {}) {
  return {
    field,
    type: 'json',
    meta: baseMeta(collection, field, 'input-code', options.note, {
      required: options.required,
      width: options.width || 'full'
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'json',
      is_nullable: options.required ? false : true,
      default_value: null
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
  // Directus's default primary key (auto-increment integer) is sufficient:
  // rows are always addressed by world_id, never by id.
  await ensureCollection(COLLECTION, {
    icon: 'place',
    note: 'Per-World editable Pin Types, Marker Styles, and pin color palette. One row per World; absence means "use the built-in defaults". See app/lib/eldra/map-pin-styles.ts.',
    displayTemplate: 'world {{world_id}} — Map Pin Settings'
  })

  // worlds.id is a Directus integer primary key (see
  // create-world-presentation-settings-schema.mjs, same column, same
  // constraint).
  await ensureField(COLLECTION, integerField(COLLECTION, 'world_id', {
    required: true,
    unique: true,
    note: 'worlds.id. Exactly one row per World; enforced as a database-level unique constraint.'
  }))

  await ensureField(COLLECTION, jsonField(COLLECTION, 'pin_types', {
    note: 'MapPinTypeOption[] -- { id, label, retired? }. A pin stores a Type\'s stable id, never its label, so renaming never breaks existing pins.'
  }))

  await ensureField(COLLECTION, jsonField(COLLECTION, 'marker_styles', {
    note: 'MapPinMarkerStyleOption[] -- { id, label, icon, retired? }. `icon` is a key into the fixed, developer-curated app/lib/eldra/map-pin-icon-catalog.ts catalog, never raw SVG.'
  }))

  await ensureField(COLLECTION, jsonField(COLLECTION, 'pin_colors', {
    note: 'MapPinColorOption[] -- { id, label, hex, retired? }. `hex` is a validated "#rrggbb" string.'
  }))

  await ensureField(COLLECTION, timestampField(COLLECTION, 'created_at', { required: true }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'updated_at', { required: true }))

  console.log('World Map Pin Settings schema is ready.')
}

createSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
