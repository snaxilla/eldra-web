#!/usr/bin/env node
// GALLERY -- safe folder Delete, Part B pre-migration safety check.
//
// READ-ONLY. Reports (never repairs) any row whose reference would
// violate the restrictive foreign keys add-media-folders-restrict-fk.mjs
// is about to add:
//   media_folders.parent_folder_id -> media_folders.id
//   directus_files.folder_ref     -> media_folders.id
//
// Postgres refuses to ADD a FOREIGN KEY constraint at all if existing
// data would already violate it -- so this is not optional diagnostics,
// it is a prerequisite: if this script finds any orphan, the migration
// WILL fail outright (safely -- it cannot half-apply) until whatever this
// reports is repaired by hand. Per this round's own instructions, that
// repair is explicitly out of scope here: this script only reports.
//
// Uses the ordinary Directus REST API (service token), same as every
// other script in this directory -- no raw DB access, nothing mutated.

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

if (!DIRECTUS_TOKEN) {
  console.error('Missing Directus token (DIRECTUS_SCHEMA_TOKEN / DIRECTUS_TOKEN).')
  process.exit(1)
}

async function dx(path) {
  const res = await fetch(`${DIRECTUS_URL.replace(/\/$/, '')}${path}`, {
    headers: { Authorization: `Bearer ${DIRECTUS_TOKEN}` }
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${typeof json === 'string' ? json : JSON.stringify(json)}`)
  return json
}

async function fetchAll(path, fields) {
  // `path` may already carry its own `?filter=...` query string (the
  // filed-files call below does) -- joining pagination params with a
  // second bare `?` would corrupt that query entirely (confirmed against
  // a real Directus 11.12.0 instance: everything after the first `?` is
  // one query string, so a literal second `?` is not a separator). Join
  // with `&` whenever `path` already contains a `?`, `?` otherwise.
  const separator = path.includes('?') ? '&' : '?'
  const rows = []
  let offset = 0
  const limit = 1000
  for (;;) {
    const res = await dx(`${path}${separator}limit=${limit}&offset=${offset}&fields=${fields}`)
    const page = Array.isArray(res?.data) ? res.data : []
    rows.push(...page)
    if (page.length < limit) break
    offset += limit
  }
  return rows
}

async function main() {
  console.log(`Checking ${DIRECTUS_URL} for media_folders / directus_files reference orphans ...`)

  const folders = await fetchAll('/items/media_folders', 'id,world_id,parent_folder_id,name')
  const folderIds = new Set(folders.map((f) => String(f.id)))

  const danglingFolderParents = folders.filter((f) => f.parent_folder_id !== null && f.parent_folder_id !== undefined && !folderIds.has(String(f.parent_folder_id)))

  console.log(`\nmedia_folders: ${folders.length} rows, ${danglingFolderParents.length} with a parent_folder_id pointing at a nonexistent folder:`)
  for (const row of danglingFolderParents) {
    console.log(`  - id=${row.id} world_id=${row.world_id} name=${JSON.stringify(row.name)} parent_folder_id=${row.parent_folder_id} (missing)`)
  }

  // directus_files is typically far larger than media_folders -- filter
  // server-side to only files that actually have a folder_ref set, never
  // paging through every unfiled file. The filter is passed as a single
  // JSON-encoded `filter` param, not Directus's flat `filter[x][_nnull]=true`
  // bracket shorthand -- confirmed against a real Directus 11.12.0 instance
  // that the flat form sends the string "true" for `_nnull`, which this
  // version rejects outright ("_nnull has to be a boolean").
  const filedFilesFilter = encodeURIComponent(JSON.stringify({ folder_ref: { _nnull: true } }))
  const filedFiles = await fetchAll(`/files?filter=${filedFilesFilter}`, 'id,title,folder_ref')
  const danglingFileRefs = filedFiles.filter((file) => !folderIds.has(String(file.folder_ref)))

  console.log(`\ndirectus_files: ${filedFiles.length} filed rows, ${danglingFileRefs.length} with a folder_ref pointing at a nonexistent folder:`)
  for (const row of danglingFileRefs) {
    console.log(`  - id=${row.id} title=${JSON.stringify(row.title)} folder_ref=${row.folder_ref} (missing)`)
  }

  const total = danglingFolderParents.length + danglingFileRefs.length
  console.log(`\n${total === 0 ? 'CLEAN' : 'ORPHANS FOUND'}: ${total} dangling reference(s).`)
  console.log(total === 0
    ? 'Safe to proceed with add-media-folders-restrict-fk.mjs.'
    : 'Do NOT run add-media-folders-restrict-fk.mjs yet -- it will fail to apply (Postgres refuses to add a FK constraint over existing violations), which is safe, but repair the rows listed above by hand first. This script does not modify anything.')
}

main().catch((error) => {
  console.error(error?.message || String(error))
  process.exit(1)
})
