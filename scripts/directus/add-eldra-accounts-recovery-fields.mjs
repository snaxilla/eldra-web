// Password Recovery for Invited Players -- adds the recovery/session-safety
// fields `eldra_accounts` needs. See server/utils/password-reset.ts,
// server/utils/password-reset-atomic.ts, and server/utils/local-sessions.ts
// for the modules that read/write these.
//
// FIELDS, AND WHY EACH ONE EXISTS:
//
//   email_verified_at / verified_email
//     "Verified email" is defined as exactly one event: a human proved
//     control of a real inbox by completing invitation acceptance
//     (world-invitations.ts's redeemInvitation). Both are set together,
//     once, on that fresh-account-creation branch, and never elsewhere. A
//     stored Directus email alone does NOT make an account eligible for
//     recovery -- server/utils/password-reset.ts re-checks the CURRENT
//     Directus email against `verified_email` at both the request and
//     confirm steps, not merely whether the timestamp is set, so an address
//     that changes after verification correctly stops being eligible.
//
//   active_reset_token_hash / reset_fence_acquired_at
//     The per-account reset fence. Mutual exclusion across two different,
//     independently-valid reset tokens for the SAME account (world-
//     invitations.ts's own provisioning lease is the direct precedent).
//     reset_fence_acquired_at is the lease's own acquisition time, checked
//     for staleness (60s, in code) exactly like that module's
//     processing_started_at.
//
//   reset_blocked_reason
//     Terminal, human-resolved state. Set whenever a reset's provider
//     write has an UNCERTAIN outcome (a thrown error from the Directus
//     password PATCH itself) or the fence is found stale (possibly a
//     crashed process that never released it). There is deliberately NO
//     automatic path that clears this and retries -- see
//     password-reset-atomic.ts's own header for why "just allow a retry"
//     risks a delayed, abandoned write silently overwriting a later,
//     successful reset. Mirrors world_invitations.review_reason's own
//     "never parsed by code, read by a human" posture.
//
//   reset_generation
//     Monotonic counter, bumped by exactly 1 the instant a reset acquires
//     its fence -- as early as possible. This is what closes the login
//     race: a login captures this value BEFORE authenticating against
//     Directus, then issues its local session only if the value is STILL
//     current at issuance time (one atomic, row-locked statement -- see
//     local-sessions.ts's issueLocalSessionAtomic). A login that started
//     before a reset, even one that resumes after the reset's own fence
//     has already been released, is rejected by this check -- a boolean
//     fence alone cannot do that, since it can be read as "clear" either
//     before the reset starts or after it finishes.
//
// COLUMN-SCOPED GRANTS. The raw-SQL writer role provisioned by
// create-eldra-recovery-writer-role.mjs is granted SELECT/UPDATE on only
// the five fence/generation columns above, never blanket access to this
// table -- eldra_accounts is not a table this feature owns the lifecycle
// of, unlike world_invitations for its own writer role.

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

const ACCOUNTS = 'eldra_accounts'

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

async function addFields() {
  await ensureField(ACCOUNTS, timestampField(ACCOUNTS, 'email_verified_at', {
    required: false,
    note: 'Set exactly once, by world-invitations.ts redeemInvitation, the moment this Account is created from an accepted invitation -- the one event in this codebase where a human proves control of a real inbox. Never set for any other account-creation path.'
  }))

  await ensureField(ACCOUNTS, stringField(ACCOUNTS, 'verified_email', {
    required: false,
    maxLength: 320,
    note: 'The normalized address email_verified_at was set for. Re-checked against the CURRENT Directus user email at both password-reset request and confirm time -- a stored email alone (this field being non-null) is not sufficient; it must still match.'
  }))

  await ensureField(ACCOUNTS, stringField(ACCOUNTS, 'active_reset_token_hash', {
    required: false,
    maxLength: 255,
    note: 'Per-account reset fence -- set only while a confirmPasswordReset call is actively working on this account, gated on being NULL (never reclaimed once held). Mirrors world_invitations.processing_attempt_id.'
  }))

  await ensureField(ACCOUNTS, timestampField(ACCOUNTS, 'reset_fence_acquired_at', {
    required: false,
    note: 'When the current reset fence was acquired. A fence older than 60s (checked in code) is never silently taken over -- it transitions the account to reset_blocked_reason instead.'
  }))

  await ensureField(ACCOUNTS, stringField(ACCOUNTS, 'reset_blocked_reason', {
    required: false,
    maxLength: 512,
    note: 'Terminal, human-resolved block. Set on any uncertain provider-write outcome or a stale (possibly crashed) fence. No code path clears this automatically -- see password-reset-atomic.ts for why. Never parsed by code.'
  }))

  await ensureField(ACCOUNTS, integerField(ACCOUNTS, 'reset_generation', {
    required: true,
    defaultValue: 0,
    note: 'Monotonic, bumped by 1 the instant a reset acquires its fence. local-sessions.ts compares a login-captured value against this, atomically, at the moment of session issuance -- the mechanism that rejects a login which began before a reset even if it resumes after the fence is released.'
  }))

  console.log('eldra_accounts recovery fields are ready.')
}

addFields().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
