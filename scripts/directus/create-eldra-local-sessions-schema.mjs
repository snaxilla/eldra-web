// Password Recovery for Invited Players -- local sessions for
// recovery-eligible accounts. See server/utils/local-sessions.ts, the only
// reader/writer, and the approved plan's "Session custody" section for the
// full rationale.
//
// WHY THIS IS A NEW COLLECTION, NOT AN EXTENSION OF eldra_sessions.
// eldra_sessions exists because an OIDC-authenticated principal has NO
// external credential to re-validate -- its own header states "no external
// token to manage" as a settled invariant. A recovery-eligible account's
// session is the opposite case: it DOES have an external (Directus)
// credential, but that credential is never handed to the browser at all,
// to close a credential-pairing gap a security review found in an earlier
// draft (a stale Directus access-token cookie, paired with someone else's
// fresh local-session cookie, would pass a check that only looks at the
// local session). Instead this collection holds the live Directus
// access/refresh token pair SERVER-SIDE, and the browser's only credential
// is this collection's own opaque, hashed token.
//
// SENSITIVITY. directus_access_token/directus_refresh_token are live,
// usable Directus credentials -- the same sensitivity class as Directus's
// own internal session store. Service-token access only; never returned in
// any API response. This is a deliberate, stated tradeoff of the "keep
// provider credentials server-side" design, not an oversight.
//
// reset_generation_at_issue is the other half of the login-race fix (see
// add-eldra-accounts-recovery-fields.mjs's own note on
// eldra_accounts.reset_generation): captured atomically, in the SAME
// statement that inserts this row, so a row can never claim a generation
// its own insert didn't actually observe live.
//
// token_hash, not the raw token, is stored for THIS collection's own
// cookie value -- same discipline as eldra_sessions.token_hash.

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

const COLLECTION = 'eldra_local_sessions'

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

function textField(collection, field, options = {}) {
  return {
    field,
    type: 'text',
    meta: baseMeta(collection, field, 'input-multiline', options.note, {
      required: options.required,
      width: options.width
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'text',
      is_nullable: options.required ? false : true,
      default_value: options.defaultValue ?? null
    }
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
    icon: 'vpn_key',
    note: 'Per-session record for recovery-eligible accounts, holding the live Directus access/refresh token pair SERVER-SIDE (service-token access only). See server/utils/local-sessions.ts, the only reader/writer.',
    displayTemplate: '{{account_id}} (gen {{reset_generation_at_issue}}, expires {{expires_at}})'
  })

  await ensureField(COLLECTION, uuidField(COLLECTION, 'account_id', {
    required: true,
    note: 'eldra_accounts.id -- the Account this session authenticates as.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'token_hash', {
    required: true,
    unique: true,
    maxLength: 255,
    note: 'SHA-256 hex digest of the raw opaque local-session token. The raw token is never stored -- only ever held in the browser cookie and briefly in server memory.'
  }))

  await ensureField(COLLECTION, textField(COLLECTION, 'directus_access_token', {
    required: true,
    note: 'Live Directus access token for this session, held server-side so the browser never carries a second, independently-presentable credential. Service-token access only; never returned in any API response.'
  }))

  await ensureField(COLLECTION, textField(COLLECTION, 'directus_refresh_token', {
    required: false,
    note: 'Live Directus refresh token for this session, updated in place whenever this session is refreshed. Same sensitivity as directus_access_token.'
  }))

  await ensureField(COLLECTION, integerField(COLLECTION, 'reset_generation_at_issue', {
    required: true,
    note: 'eldra_accounts.reset_generation as observed, atomically, by the single statement that inserted this row. Compared against the account\'s current value on every request -- a mismatch means a reset has superseded this session since it was issued.'
  }))

  await ensureField(COLLECTION, timestampField(COLLECTION, 'created_at', { required: true }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'expires_at', { required: true }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'revoked_at', { required: false }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'last_used_at', { required: false }))

  console.log('Eldra Local Sessions schema is ready.')
}

createSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
