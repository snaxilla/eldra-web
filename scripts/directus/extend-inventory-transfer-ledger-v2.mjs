#!/usr/bin/env node
// Additive, idempotent: lets the existing inventory-transfer ledger
// (`character_sheet_inventory_transfers`) describe V2 character grants and
// trades accurately.
//
// WHY (see server/utils/character-v2-holdings.ts):
//   * `ledger_model` ('v2' for V2 rows; null/'legacy' for everything written
//     before). A row is a V2 operation ONLY when this says so. V2 rows carry
//     character ENTITY ids (source_entity_id / target_entity_id) and no sheet
//     ids -- they used to be told apart by a `target_sheet_id = 0` sentinel,
//     which is a lie about a column that means "character_sheets.id".
//   * `operation_key` (unique, nullable): the durable identity of one grant or
//     one offer, supplied by the caller. A retry after an uncertain commit
//     re-sends the same key and finds the row that did (or did not) commit,
//     instead of granting or offering twice. Accept/decline/cancel need no key:
//     the offer's own id + status is their identity.
//   * `target_sheet_id` becomes nullable (it was required, only to hold the 0
//     sentinel). Relaxing NOT NULL changes no existing row and no legacy reader.
//
// Existing rows are untouched. Safe to run on every deploy. Run with
// DIRECTUS_URL / DIRECTUS_TOKEN (schema permission) -- like the other
// scripts in this directory. Not run automatically; see the Deployment
// Checklist in CLAUDE.md. Pair with grant-resource-writer-ledger-access.mjs.

const DIRECTUS_URL = process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || ''
const DIRECTUS_TOKEN = process.env.DIRECTUS_SCHEMA_TOKEN || process.env.DIRECTUS_TOKEN || ''
const COLLECTION = 'character_sheet_inventory_transfers'

if (!DIRECTUS_URL || !DIRECTUS_TOKEN) {
  console.error('DIRECTUS_URL and DIRECTUS_TOKEN (or DIRECTUS_SCHEMA_TOKEN) are required.')
  process.exit(1)
}

async function dx(path, options = {}) {
  const res = await fetch(`${DIRECTUS_URL.replace(/\/$/, '')}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${DIRECTUS_TOKEN}`, 'Content-Type': 'application/json', ...(options.headers || {}) }
  })
  const body = await res.text()
  let json = null
  try { json = body ? JSON.parse(body) : null } catch { json = body }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${typeof json === 'string' ? json : JSON.stringify(json)}`)
  return json
}

const fields = await dx(`/fields/${COLLECTION}`)
const byName = new Map((Array.isArray(fields?.data) ? fields.data : []).map(row => [String(row.field), row]))
if (!byName.size) {
  console.error(`Collection ${COLLECTION} does not exist -- run create-inventory-transfer-schema.mjs first.`)
  process.exit(1)
}

async function ensureString(field, note, extra = {}) {
  if (byName.has(field)) {
    console.log(`Field exists: ${COLLECTION}.${field}`)
    return
  }
  await dx(`/fields/${COLLECTION}`, {
    method: 'POST',
    body: JSON.stringify({
      field,
      type: 'string',
      meta: { collection: COLLECTION, field, interface: 'input', display: 'raw', hidden: false, readonly: false, width: 'half', note, required: false },
      schema: { name: field, table: COLLECTION, data_type: 'character varying', max_length: 255, is_nullable: true, default_value: null, ...extra }
    })
  })
  console.log(`Created field: ${COLLECTION}.${field}`)
}

await ensureString('ledger_model', "'v2' for a V2 character grant/trade (entity ids only, no sheet ids). Null/'legacy' = character_sheets-based row.")
await ensureString('operation_key', 'Durable identity of one V2 grant/offer so a retry cannot repeat it. Unique when set.', { is_unique: true })

const target = byName.get('target_sheet_id')
if (target?.schema?.is_nullable === false) {
  await dx(`/fields/${COLLECTION}/target_sheet_id`, {
    method: 'PATCH',
    body: JSON.stringify({
      meta: { required: false, note: 'Receiving character_sheets.id. Null for V2 rows (see ledger_model).' },
      schema: { is_nullable: true }
    })
  })
  console.log(`Relaxed NOT NULL: ${COLLECTION}.target_sheet_id`)
} else {
  console.log(`Already nullable: ${COLLECTION}.target_sheet_id`)
}
console.log('V2 ledger columns are ready.')
