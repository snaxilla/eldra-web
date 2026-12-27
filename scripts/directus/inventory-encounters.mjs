// READ-ONLY inventory and conflict assessment for the encounter tracker
// rollout. It performs GET requests only and changes nothing.
//
//   node scripts/directus/inventory-encounters.mjs
//
// Env: DIRECTUS_URL, DIRECTUS_TOKEN (read access to entities and block_instances).
//
// Reports, per World: how many encounter entities exist, how many are LIVE
// legacy encounters (a v1 `encounter_state` block that is active with a
// current turn), and flags every World with MORE THAN ONE live legacy
// encounter -- those cannot all keep running under the one-active-encounter
// limit, and the GM must end the extras explicitly (the app never does it).
// Exit code 0 when no conflicts, 2 when at least one World has a conflict.
const base = (process.env.DIRECTUS_URL || process.env.NUXT_PUBLIC_DIRECTUS_URL || '').replace(/\/$/, '')
const token = process.env.DIRECTUS_TOKEN || process.env.DIRECTUS_SCHEMA_TOKEN || ''
if (!base || !token) {
  console.error('Set DIRECTUS_URL and DIRECTUS_TOKEN.')
  process.exit(1)
}

async function get(path) {
  const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } })
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`)
  return (await res.json()).data ?? []
}

const encounters = await get('/items/entities?filter[entity_type][_eq]=encounter&fields=id,world_id,title,visibility&limit=-1')
if (!encounters.length) {
  console.log('No encounter entities exist. Nothing to adopt, nothing can conflict.')
  process.exit(0)
}

const ids = encounters.map((e) => e.id).join(',')
const blocks = await get(`/items/block_instances?filter[entity_id][_in]=${ids}&filter[block_key][_eq]=encounter_state&fields=entity_id,data&limit=-1`)
const legacyByEntity = new Map(blocks.map((b) => [String(b.entity_id), b.data]))

let revisionCounts = new Map()
try {
  const revs = await get('/items/encounter_revisions?fields=encounter_id&limit=-1')
  for (const r of revs) revisionCounts.set(String(r.encounter_id), (revisionCounts.get(String(r.encounter_id)) ?? 0) + 1)
} catch {
  revisionCounts = null // the additive schema is not provisioned yet (expected before step b)
}

const worlds = new Map()
for (const e of encounters) {
  const w = String(e.world_id)
  const legacy = legacyByEntity.get(String(e.id))
  const live = Boolean(legacy && legacy.status !== 'ended' && typeof legacy.currentTurnCharacterId === 'string' && legacy.currentTurnCharacterId)
  const row = worlds.get(w) ?? { total: 0, legacyLive: [], withRevisions: 0 }
  row.total += 1
  if (live) row.legacyLive.push({ id: e.id, title: e.title })
  if (revisionCounts?.get(String(e.id))) row.withRevisions += 1
  worlds.set(w, row)
}

let conflicts = 0
for (const [world, row] of worlds) {
  const flag = row.legacyLive.length > 1 ? '  CONFLICT' : ''
  if (flag) conflicts += 1
  console.log(`world ${world}: ${row.total} encounter(s), ${row.legacyLive.length} live legacy${revisionCounts ? `, ${row.withRevisions} already on revisions` : ''}${flag}`)
  if (row.legacyLive.length > 1) for (const e of row.legacyLive) console.log(`    live: #${e.id} ${e.title}`)
}
console.log(conflicts
  ? `\n${conflicts} World(s) have more than one live legacy encounter. Nothing is changed by the app: the GM must End the extras explicitly.`
  : '\nNo World has more than one live legacy encounter.')
process.exit(conflicts ? 2 : 0)
