// World Chat schema -- three new, additive collections. No existing
// collection is altered. Idempotent; fails rather than adopting a same-named
// collection with a different shape.
//
//   node scripts/directus/create-chat-schema.mjs
//
// Env: DIRECTUS_URL, DIRECTUS_TOKEN (or DIRECTUS_SCHEMA_TOKEN).
//
// `accountability: null` on purpose: Directus would otherwise copy every
// message body into its activity/revision log, a second place private text
// would live. No Directus permissions are created; only the service token the
// application already uses reads or writes these.
import { pathToFileURL } from 'node:url'
import { createDirectusClient, findSchemaProblems, listCollections, listFields, provisionCollection, resolveDirectusConfig } from './lib/schema-helpers.mjs'

const worldId = { field: 'world_id', type: 'integer', required: true, indexed: true }

export const CHAT_COLLECTIONS = [
  {
    collection: 'eldra_chat_messages',
    icon: 'chat',
    accountability: null,
    fields: [
      worldId,
      { field: 'conversation_key', type: 'string', required: true, indexed: true },
      { field: 'sender_account_id', type: 'string', required: true },
      { field: 'body', type: 'text', required: true },
      { field: 'seq', type: 'bigInteger', required: true, indexed: true },
      { field: 'sent_at', type: 'timestamp', required: true },
      { field: 'dedupe_key', type: 'string', required: true, unique: true }
    ]
  },
  {
    collection: 'eldra_chat_reads',
    icon: 'mark_chat_read',
    accountability: null,
    fields: [
      { field: 'read_key', type: 'string', required: true, unique: true },
      worldId,
      { field: 'account_id', type: 'string', required: true, indexed: true },
      { field: 'conversation_key', type: 'string', required: true },
      { field: 'last_read_seq', type: 'bigInteger', required: true }
    ]
  },
  {
    collection: 'eldra_chat_party_guests',
    icon: 'group_add',
    accountability: null,
    fields: [
      { field: 'guest_key', type: 'string', required: true, unique: true },
      worldId,
      { field: 'conversation_key', type: 'string', required: true, indexed: true },
      { field: 'account_id', type: 'string', required: true },
      { field: 'added_by_account_id', type: 'string', required: true },
      { field: 'added_at', type: 'timestamp', required: true }
    ]
  }
]

export async function provisionChatSchema(dx, log = console.log) {
  const collections = await listCollections(dx)

  // Checked before anything is written: an unrelated collection that happens
  // to share a name must not gain our fields.
  for (const spec of CHAT_COLLECTIONS) {
    if (!collections.has(spec.collection)) continue
    const live = await listFields(dx, spec.collection)
    const expected = new Set(['id', ...spec.fields.map(field => field.field)])
    const foreign = [...live.keys()].filter(field => !expected.has(field))
    if (foreign.length > 0) {
      throw new Error(`Collection ${spec.collection} already exists with unexpected fields (${foreign.join(', ')}). Nothing was changed.`)
    }
  }

  for (const spec of CHAT_COLLECTIONS) await provisionCollection(dx, spec, log)

  const problems = []
  for (const spec of CHAT_COLLECTIONS) problems.push(...await findSchemaProblems(dx, spec))
  if (problems.length > 0) throw new Error(`Chat schema is incomplete:\n  ${problems.join('\n  ')}`)
}

async function main() {
  const config = resolveDirectusConfig()
  if (!config.token) throw new Error('Missing Directus token for schema migration.')
  await provisionChatSchema(createDirectusClient(config))
  console.log('Chat schema is ready.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
