// Campaigns & Parties foundation schema.
//
// World -> Campaigns -> Parties. World stays the shared setting/membership/
// content-pack/rules boundary (unchanged); a Campaign is an ongoing game
// within a World with its own Account roster, and a Party groups Player
// Characters within a Campaign. See server/utils/campaigns.ts,
// server/utils/parties.ts, and server/utils/character-campaign-placements.ts
// for the application logic this schema backs.
//
// FOUR collections, all additive, nothing altered on `entities`/`worlds`/
// `world_memberships`:
//
//   campaigns                       -- one row per Campaign.
//   campaign_memberships            -- which Account belongs to which
//                                       Campaign. Soft-removed (status),
//                                       never hard-deleted, so Campaign
//                                       roster history survives a member's
//                                       removal -- the same "preserve
//                                       history" requirement this task's own
//                                       brief names, applied the way
//                                       world_invitations already does for
//                                       its own lifecycle (status column,
//                                       not DELETE), rather than
//                                       world_memberships' own hard-delete
//                                       precedent, which predates that
//                                       requirement.
//   parties                         -- one row per Party, belonging to a
//                                       Campaign. Archived via status, like
//                                       campaigns.
//   character_campaign_placements   -- one row per CONTINUOUS span of a
//                                       character's Campaign assignment.
//                                       `party_id` is mutable in place while
//                                       the row is active (moving a
//                                       character between Parties, or
//                                       unpartying it, never ends the
//                                       Campaign-level span); moving a
//                                       character to a DIFFERENT Campaign
//                                       always ends the active row and
//                                       inserts a new one, which is what
//                                       makes every row's own
//                                       started_at/ended_at/ended_reason a
//                                       complete, append-only history of
//                                       every Campaign a character has ever
//                                       been assigned to -- no separate
//                                       change-log collection is needed for
//                                       that. A single row holding BOTH
//                                       campaign_id and party_id together
//                                       is also what makes "at most one
//                                       active Campaign, and within it at
//                                       most one active Party" trivially
//                                       true structurally (a column can only
//                                       hold one value) -- the real
//                                       concurrency hazard (two simultaneous
//                                       assignments racing to both insert an
//                                       ACTIVE row for the same character) is
//                                       closed by a partial UNIQUE INDEX
//                                       added separately in
//                                       create-campaign-placement-unique-index.mjs
//                                       (Directus's Fields/Collections API
//                                       cannot create one, same limitation
//                                       create-resources-unique-index.mjs
//                                       already worked around for
//                                       `resources` block_instances rows --
//                                       see that script's own header). This
//                                       script does not create that index;
//                                       it is a separate, manually-run DDL
//                                       step, same precedent.
//
// NO DATABASE-LEVEL FOREIGN KEYS anywhere in this schema, matching every
// other collection in this codebase that references `entities.id`/
// `worlds.id`/`eldra_accounts.id` (Directus's Fields API cannot declare
// one) -- every cross-reference here is validated in application code
// (server/utils/campaigns.ts / parties.ts / character-campaign-placements.ts),
// exactly where world-memberships.ts and character-ownership.ts already
// validate their own equivalents.
//
// `campaign_memberships` uniqueness (at most one ACTIVE row per
// (campaign_id, account_id)) is an APPLICATION-level invariant for the same
// reason world_memberships.ts's own (world_id, account_id) uniqueness is --
// Directus's Fields API only supports single-column uniqueness.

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

const CAMPAIGNS = 'campaigns'
const CAMPAIGN_MEMBERSHIPS = 'campaign_memberships'
const PARTIES = 'parties'
const CHARACTER_CAMPAIGN_PLACEMENTS = 'character_campaign_placements'
const CHARACTER_PARTY_PLACEMENT_HISTORY = 'character_party_placement_history'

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
      width: options.width || 'full'
    }),
    schema: {
      name: field,
      table: collection,
      data_type: 'text',
      is_nullable: options.required ? false : true,
      default_value: null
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
  // ---------------------------------------------------------------------
  // campaigns
  // ---------------------------------------------------------------------
  await ensureCollection(CAMPAIGNS, {
    icon: 'theater_comedy',
    note: 'An ongoing game within a World, with its own Account roster. See server/utils/campaigns.ts, the only writer.',
    displayTemplate: '{{name}} (world {{world_id}}, {{status}})'
  })

  await ensureField(CAMPAIGNS, integerField(CAMPAIGNS, 'world_id', {
    required: true,
    note: 'worlds.id -- the World this Campaign belongs to.'
  }))

  await ensureField(CAMPAIGNS, stringField(CAMPAIGNS, 'name', {
    required: true,
    maxLength: 255,
    note: 'Display name, editable by Owner/GM.'
  }))

  await ensureField(CAMPAIGNS, textField(CAMPAIGNS, 'description', {
    required: false,
    note: 'Optional free-text description, editable by Owner/GM.'
  }))

  await ensureField(CAMPAIGNS, stringField(CAMPAIGNS, 'status', {
    required: true,
    defaultValue: 'active',
    note: "One of: active | archived. Archiving releases every character from active placement in this Campaign (character_campaign_placements rows end with ended_reason='campaign_archived') while preserving their history; unarchiving restores the Campaign itself, never old placements automatically (server/utils/campaigns.ts)."
  }))

  await ensureField(CAMPAIGNS, uuidField(CAMPAIGNS, 'created_by_account_id', {
    required: false,
    note: 'eldra_accounts.id of whoever created this Campaign. Display-only.'
  }))

  await ensureField(CAMPAIGNS, timestampField(CAMPAIGNS, 'created_at', { required: true }))
  await ensureField(CAMPAIGNS, timestampField(CAMPAIGNS, 'updated_at', { required: true }))
  await ensureField(CAMPAIGNS, timestampField(CAMPAIGNS, 'archived_at', { required: false }))

  // ---------------------------------------------------------------------
  // campaign_memberships
  // ---------------------------------------------------------------------
  await ensureCollection(CAMPAIGN_MEMBERSHIPS, {
    icon: 'groups',
    note: 'Which Account belongs to which Campaign. Soft-removed via `status`, never hard-deleted -- see this file\'s own header on why. See server/utils/campaigns.ts, the only writer.',
    displayTemplate: 'campaign {{campaign_id}} — {{account_id}} ({{status}})'
  })

  await ensureField(CAMPAIGN_MEMBERSHIPS, uuidField(CAMPAIGN_MEMBERSHIPS, 'campaign_id', {
    required: true,
    note: 'campaigns.id.'
  }))

  await ensureField(CAMPAIGN_MEMBERSHIPS, integerField(CAMPAIGN_MEMBERSHIPS, 'world_id', {
    required: true,
    note: 'worlds.id, denormalized from the owning Campaign so a query can filter/scope without a join.'
  }))

  await ensureField(CAMPAIGN_MEMBERSHIPS, uuidField(CAMPAIGN_MEMBERSHIPS, 'account_id', {
    required: true,
    note: 'eldra_accounts.id. Validated to hold a CURRENT world_memberships row for this Campaign\'s World before this row is written (server/utils/campaigns.ts).'
  }))

  await ensureField(CAMPAIGN_MEMBERSHIPS, stringField(CAMPAIGN_MEMBERSHIPS, 'status', {
    required: true,
    defaultValue: 'active',
    note: 'One of: active | removed. A "removed" row is permanent history, never deleted or reused -- re-adding the same Account creates a NEW row rather than reviving this one, matching character_campaign_placements\' own append-only spans.'
  }))

  await ensureField(CAMPAIGN_MEMBERSHIPS, timestampField(CAMPAIGN_MEMBERSHIPS, 'joined_at', { required: true }))
  await ensureField(CAMPAIGN_MEMBERSHIPS, timestampField(CAMPAIGN_MEMBERSHIPS, 'removed_at', { required: false }))
  await ensureField(CAMPAIGN_MEMBERSHIPS, timestampField(CAMPAIGN_MEMBERSHIPS, 'created_at', { required: true }))
  await ensureField(CAMPAIGN_MEMBERSHIPS, timestampField(CAMPAIGN_MEMBERSHIPS, 'updated_at', { required: true }))

  // ---------------------------------------------------------------------
  // parties
  // ---------------------------------------------------------------------
  await ensureCollection(PARTIES, {
    icon: 'diversity_3',
    note: 'A group of Player Characters within a Campaign. See server/utils/parties.ts, the only writer.',
    displayTemplate: '{{name}} (campaign {{campaign_id}}, {{status}})'
  })

  await ensureField(PARTIES, uuidField(PARTIES, 'campaign_id', {
    required: true,
    note: 'campaigns.id -- the Campaign this Party belongs to.'
  }))

  await ensureField(PARTIES, integerField(PARTIES, 'world_id', {
    required: true,
    note: 'worlds.id, denormalized from the owning Campaign.'
  }))

  await ensureField(PARTIES, stringField(PARTIES, 'name', {
    required: true,
    maxLength: 255
  }))

  await ensureField(PARTIES, textField(PARTIES, 'description', { required: false }))

  await ensureField(PARTIES, stringField(PARTIES, 'status', {
    required: true,
    defaultValue: 'active',
    note: "One of: active | archived. Archiving a Party moves its active characters to the Campaign's unpartied roster (their character_campaign_placements row keeps its Campaign assignment; only party_id is cleared) -- it never ends their Campaign placement. Unarchiving restores the Party itself, never old placements automatically (server/utils/parties.ts)."
  }))

  await ensureField(PARTIES, timestampField(PARTIES, 'created_at', { required: true }))
  await ensureField(PARTIES, timestampField(PARTIES, 'updated_at', { required: true }))
  await ensureField(PARTIES, timestampField(PARTIES, 'archived_at', { required: false }))

  // ---------------------------------------------------------------------
  // character_campaign_placements
  // ---------------------------------------------------------------------
  await ensureCollection(CHARACTER_CAMPAIGN_PLACEMENTS, {
    icon: 'badge',
    note: 'One row per CONTINUOUS span of a character\'s Campaign assignment -- see this file\'s own header for why party_id is mutable in place while campaign moves always end-and-recreate. See server/utils/character-campaign-placements.ts, the only writer. CONCURRENCY: the single-active-row invariant this collection depends on is enforced by a partial UNIQUE INDEX added separately by create-campaign-placement-unique-index.mjs (a one-off, manually-run DDL migration, NOT part of this script and NOT registered in bootstrap.mjs -- Directus\'s Fields/Collections API cannot create one), not by this schema alone.',
    displayTemplate: 'entity {{entity_id}} — campaign {{campaign_id}} / party {{party_id}} ({{status}})'
  })

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, integerField(CHARACTER_CAMPAIGN_PLACEMENTS, 'entity_id', {
    required: true,
    note: 'entities.id -- the character this placement span describes.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, integerField(CHARACTER_CAMPAIGN_PLACEMENTS, 'world_id', {
    required: true,
    note: 'worlds.id, denormalized from the owning Campaign.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, uuidField(CHARACTER_CAMPAIGN_PLACEMENTS, 'campaign_id', {
    required: true,
    note: 'campaigns.id this span assigns the character to.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, uuidField(CHARACTER_CAMPAIGN_PLACEMENTS, 'party_id', {
    required: false,
    note: 'parties.id, or null for "unpartied" within this Campaign. Mutable in place while this row is the character\'s active span (see this file\'s own header) -- only the CURRENT Party is recorded; moving between Parties does not create a new row.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, stringField(CHARACTER_CAMPAIGN_PLACEMENTS, 'status', {
    required: true,
    defaultValue: 'active',
    note: 'One of: active | ended. At most one ACTIVE row may exist per entity_id -- see the partial unique index this file\'s header names.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, stringField(CHARACTER_CAMPAIGN_PLACEMENTS, 'ended_reason', {
    required: false,
    maxLength: 64,
    note: "Diagnostic only, not validated against a fixed enum: e.g. 'moved', 'unassigned', 'campaign_archived', 'member_removed', 'ownership_transferred'. Null while status='active'."
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, uuidField(CHARACTER_CAMPAIGN_PLACEMENTS, 'actor_account_id', {
    required: true,
    note: 'eldra_accounts.id of whoever STARTED this span (Principal.accountId at the time). Never overwritten once set -- see ended_by_account_id for who ended it.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, uuidField(CHARACTER_CAMPAIGN_PLACEMENTS, 'ended_by_account_id', {
    required: false,
    note: 'eldra_accounts.id of whoever ENDED this span (a direct unassign/move, or the Account performing a cascading action -- e.g. archiving the Campaign). Null while status=\'active\'.'
  }))

  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, timestampField(CHARACTER_CAMPAIGN_PLACEMENTS, 'started_at', { required: true }))
  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, timestampField(CHARACTER_CAMPAIGN_PLACEMENTS, 'ended_at', { required: false }))
  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, timestampField(CHARACTER_CAMPAIGN_PLACEMENTS, 'created_at', { required: true }))
  await ensureField(CHARACTER_CAMPAIGN_PLACEMENTS, timestampField(CHARACTER_CAMPAIGN_PLACEMENTS, 'updated_at', { required: true }))

  // ---------------------------------------------------------------------
  // character_party_placement_history
  // ---------------------------------------------------------------------
  // Append-only event log for PARTY-level transitions -- added after the
  // first cut of this feature shipped with no audit trail for Party moves
  // (character_campaign_placements.party_id is mutable in place, by
  // design, for the CURRENT value; nothing recorded what it used to be).
  // This collection is the "smallest coherent" fix: one row per observed
  // party_id CHANGE (never written when the before/after value is
  // unchanged, which is what makes a duplicate/retried request a no-op
  // here rather than a second misleading row), covering: entering a Party
  // (previous_party_id null), moving between Parties, explicitly leaving
  // to Unpartied, a Party being archived out from under its members, and
  // a Campaign-level placement ending while the character was in a Party
  // (also a "leaving" event). Pure history -- the CURRENT party is always
  // character_campaign_placements.party_id; nothing reads this collection
  // to decide current state. See server/utils/character-campaign-placements.ts,
  // the only writer.
  await ensureCollection(CHARACTER_PARTY_PLACEMENT_HISTORY, {
    icon: 'history',
    note: 'Append-only log of Party-level transitions (entering/moving/leaving a Party), separate from the live party_id on character_campaign_placements. See server/utils/character-campaign-placements.ts, the only writer.',
    displayTemplate: 'entity {{entity_id}} — {{previous_party_id}} -> {{new_party_id}} ({{reason}})'
  })

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, integerField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'entity_id', {
    required: true,
    note: 'entities.id -- the character this transition happened to.'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, integerField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'world_id', {
    required: true,
    note: 'worlds.id, denormalized.'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, uuidField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'campaign_id', {
    required: true,
    note: 'campaigns.id -- the Campaign this transition happened within.'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, uuidField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'placement_id', {
    required: true,
    note: 'character_campaign_placements.id -- the Campaign-assignment span this transition happened within.'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, uuidField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'previous_party_id', {
    required: false,
    note: 'parties.id the character was in immediately before this transition, or null if they were unpartied (including a brand-new placement).'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, uuidField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'new_party_id', {
    required: false,
    note: 'parties.id the character moved into, or null if they left to Unpartied (including their Campaign placement ending entirely).'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, uuidField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'actor_account_id', {
    required: true,
    note: 'eldra_accounts.id of whoever caused this transition (a direct move, or the Account performing a cascading action -- e.g. archiving the Party).'
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, stringField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'reason', {
    required: true,
    maxLength: 64,
    note: "Diagnostic only, not validated against a fixed enum: e.g. 'assigned', 'moved_party', 'unpartied', 'party_archived', plus every character_campaign_placements ended_reason ('moved', 'unassigned', 'campaign_archived', 'member_removed', 'ownership_transferred', 'stale_revalidation') when the ended span had a Party."
  }))

  await ensureField(CHARACTER_PARTY_PLACEMENT_HISTORY, timestampField(CHARACTER_PARTY_PLACEMENT_HISTORY, 'created_at', { required: true }))

  console.log('Campaigns & Parties schema is ready.')
}

createSchema().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
