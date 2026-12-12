// World Invitations schema -- Player Onboarding Pass 2 (Email Invite Flow).
// See server/utils/world-invitations.ts / server/utils/world-invitation-atomic.ts
// for the two modules that read/write this collection, and the approved
// plan's own "Acceptance and recovery" section for the full status
// lifecycle this schema exists to support.
//
// STATUS LIFECYCLE (forward-only, never reverted):
//   issued -> claimed -> (needs_review | accepted)
//   issued -> revoked
//   issued -> expired (lazy -- classified by expires_at, never written)
//
// WHY processing_attempt_id/processing_started_at EXIST, SEPARATE FROM
// status. A `claimed` row can be mid-provisioning (creating a Directus
// user, granting membership) for an arbitrary amount of time. These two
// fields are a short-lived (60s, enforced in code, not here) provisioning
// LEASE: only one request may hold it at a time, and -- per the plan's own
// no-reclaim rule -- a second request that finds a lease older than 60s
// never takes it over. It flags the row `needs_review` instead. See
// server/utils/world-invitation-atomic.ts's acquireProvisioningLeaseAtomic/
// flagStaleProvisioningAtomic.
//
// review_reason is a plain-language note for the admin-facing needs_review
// case (an email collision, a stale lease, or an uncertain write at any
// step) -- shown in the GM's Pending Invites list, never parsed by code.
//
// token_hash, not the raw token, is stored -- same reasoning as
// create-eldra-sessions-schema.mjs's own token_hash field: a read of this
// table hands over nothing usable as an invitation on its own.
//
// COMPOSITE UNIQUENESS: Directus's Fields API only supports single-column
// uniqueness (same limitation create-world-memberships-schema.mjs's own
// note documents for (world_id, account_id)) -- "at most one active invite
// per (world_id, email)" is an APPLICATION-level invariant, enforced by
// server/utils/world-invitations.ts's createInvitation before insert, not
// a database constraint. token_hash itself IS a real single-column unique
// constraint, since nothing else needs to vary together with it.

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

const COLLECTION = 'world_invitations'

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
    }
  }

  // Primary key type must be declared at collection-creation time (cannot
  // change later via /fields) -- same reasoning as
  // create-world-memberships-schema.mjs/create-eldra-sessions-schema.mjs.
  if (options.primaryKey === 'uuid') {
    body.fields = [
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
    icon: 'mail',
    primaryKey: 'uuid',
    note: 'Email invites for Player onboarding. See server/utils/world-invitations.ts (orchestration) and server/utils/world-invitation-atomic.ts (atomic status/lease transitions, raw SQL -- see that module\'s own header for why). Status lifecycle: issued -> claimed -> (needs_review | accepted), plus revoked/expired (expired is lazy, classified from expires_at, never written). Never a database-level composite unique on (world_id, email) -- Directus\'s Fields API only supports single-column uniqueness; enforced in server/utils/world-invitations.ts before insert instead.',
    displayTemplate: '{{email}} — world {{world_id}} ({{status}})'
  })

  await ensureField(COLLECTION, integerField(COLLECTION, 'world_id', {
    required: true,
    note: 'worlds.id -- the World this invite grants Player membership in.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'email', {
    required: true,
    note: 'The invited recipient\'s email address, as the GM typed it. Never used as an identity key for an EXISTING account (see eldra-accounts.ts\'s "email is never an identity input" rule) -- only as where to send this invite and what email the new account this invite provisions will use.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'role', {
    required: true,
    note: 'Always "player" in this pass -- acceptance grants Player membership only. Kept as a string column (not hardcoded in the schema) for forward compatibility with a future invite-as-other-role design, not because this pass itself varies it.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'status', {
    required: true,
    note: 'One of: issued | claimed | needs_review | accepted | revoked | expired (expired is never written -- classified lazily from expires_at). Not a Directus enum -- validated in application code, matching entities.visibility\'s own existing convention.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'token_hash', {
    required: true,
    unique: true,
    maxLength: 255,
    note: 'SHA-256 hex digest of the raw invitation token. The raw token is NEVER stored -- it exists only in the emailed link and briefly in server memory while handling one request, same discipline as eldra_sessions.token_hash.'
  }))

  await ensureField(COLLECTION, uuidField(COLLECTION, 'invited_by_account_id', {
    required: true,
    note: 'eldra_accounts.id of the GM/Owner who sent this invite.'
  }))

  await ensureField(COLLECTION, uuidField(COLLECTION, 'accepting_account_id', {
    required: false,
    note: 'eldra_accounts.id of the Directus user THIS invitation\'s own provisioning created. Recorded once, by recordAcceptingAccountAtomic, and NEVER from an external email lookup -- the only evidence this module\'s "durable evidence only" rule trusts that an account belongs to this invitation.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'processing_attempt_id', {
    required: false,
    maxLength: 255,
    note: 'Provisioning lease owner -- a fresh random id generated per accept request. Set only while status=claimed and no lease is currently held; never reclaimed by a second request once set, even if stale (see processing_started_at).'
  }))

  await ensureField(COLLECTION, timestampField(COLLECTION, 'processing_started_at', {
    required: false,
    note: 'When the current provisioning lease (processing_attempt_id) was acquired. A lease older than 60s (checked in code, not here) is never taken over by a new request -- it is flagged needs_review instead.'
  }))

  await ensureField(COLLECTION, stringField(COLLECTION, 'review_reason', {
    required: false,
    maxLength: 512,
    note: 'Plain-language note for an admin resolving a needs_review invitation -- e.g. an email collision, a stale provisioning lease, or an uncertain write at some step. Never parsed by code.'
  }))

  await ensureField(COLLECTION, timestampField(COLLECTION, 'created_at', { required: true }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'updated_at', { required: true }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'expires_at', {
    required: true,
    note: '7 days from creation (matches eldra-sessions.ts\'s own refresh-cookie lifetime) -- checked lazily at read/claim time, never swept by a background job in this pass.'
  }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'claimed_at', { required: false }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'accepted_at', { required: false }))
  await ensureField(COLLECTION, timestampField(COLLECTION, 'revoked_at', { required: false }))

  console.log('World Invitations schema is ready.')
}

createSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
