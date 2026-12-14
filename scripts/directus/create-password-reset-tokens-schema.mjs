// Password Recovery for Invited Players -- reset-token schema. See
// server/utils/password-reset.ts (orchestration) and
// server/utils/password-reset-atomic.ts (atomic claim/fence transitions,
// raw SQL -- see that module's own header for why) for the two modules that
// read/write this collection.
//
// BOUND TO A SPECIFIC ACCOUNT AND CREDENTIAL IDENTITY AT ISSUANCE, RE-
// CHECKED AT CONFIRM. account_id/directus_user_id/email are all snapshotted
// the moment a reset is requested. confirmPasswordReset re-reads the
// Directus user's CURRENT email and requires it to still equal both this
// row's `email` and the account's `verified_email` -- if the address
// changed in between (by any means), the reset is refused rather than
// silently recovering an account whose ownership of that address is no
// longer established.
//
// token_hash, not the raw token, is stored -- same discipline as
// eldra_sessions.token_hash / world_invitations.token_hash.
//
// Single-use is enforced by `used_at`, set exactly once by
// password-reset-atomic.ts's acquireFenceAndConsumeTokenAtomic -- a plain
// GET of this row (the preview route) never touches it.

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

const COLLECTION = 'eldra_password_reset_tokens'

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
      icon: options.icon || 'settings_suggest',
      note: options.note || null,
      display_template: options.displayTemplate || null,
      hidden: false,
      singleton: false,
      accountability: 'all'
    },
    schema: {
      name: collection
    },
    fields: [
      {
        field: 'id',
        type: 'uuid',
        meta: {
          hidden: true,
          interface: 'input',
          readonly: true,
          special: ['uuid']
        },
        schema: {
          is_primary_key: true,
          has_auto_increment: false,
          data_type: 'uuid',
          length: 36
        }
      }
    ]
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

function uuidField(collection, field, options = {}) {
  return {
    field,
    type: 'uuid',
    meta: baseMeta(collection, field, 'input', options.note, {
      required: options.required,
      width: options.width
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'uuid',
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
      is_unique: options.unique === true,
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
    icon: 'password',
    note: 'Password-reset tokens for local (Directus-credentialed) accounts with a verified email. See server/utils/password-reset.ts (orchestration) and server/utils/password-reset-atomic.ts (atomic claim/fence transitions).',
    displayTemplate: '{{email}} (expires {{expires_at}})'
  })

  await ensureField(COLLECTION, uuidField(COLLECTION, 'account_id', {
    required: true,
    note: 'eldra_accounts.id this token authenticates a reset for.'
  }))

  await ensureField(COLLECTION, uuidField(COLLECTION, 'directus_user_id', {
    required: true,
    note: 'The Directus user id (credential identity) this token was bound to at issuance -- re-checked at confirm time, not merely trusted from this row.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'email', {
    required: true,
    maxLength: 320,
    note: 'The verified address this token was issued against, snapshotted at request time. Re-checked against the account\'s current verified_email AND the Directus user\'s current email at confirm time -- any mismatch fails the reset.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'token_hash', {
    required: true,
    unique: true,
    maxLength: 255,
    note: 'SHA-256 hex digest of the raw reset token. The raw token is never stored -- only ever in the emailed link and briefly in server memory.'
  }))

  await ensureField(COLLECTION, timestampField(COLLECTION, 'created_at', { required: true }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'expires_at', {
    required: true,
    note: '30 minutes from creation, checked lazily at preview/confirm time.'
  }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'used_at', {
    required: false,
    note: 'Set exactly once, by acquireFenceAndConsumeTokenAtomic. A GET preview never sets this.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'requested_ip', {
    required: false,
    maxLength: 64,
    note: 'Audit-only -- never used in any eligibility or rate-limit decision beyond the account-scoped count already covered by this table\'s own rows.'
  }))

  console.log('Password Reset Tokens schema is ready.')
}

createSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
