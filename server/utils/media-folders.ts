// Unified Gallery Pass 2 -- World-scoped Media Gallery folders.
//
// Backs the Gallery/picker's "All Media" / "Unfiled" / nested folder
// navigation, New Folder, Rename Folder, Move Folder, and moving ONE file
// to a folder or back to Unfiled. See
// .github/docs/architecture/unified-media-gallery-plan.md §3 for why this
// is a new, application-owned `media_folders` collection rather than
// Directus's own built-in `directus_folders` -- this app's World-scoped
// authorization model has no way to attach World ownership to a
// Directus-native folder row.
//
// Gallery Final Pass (folder management) -- folder REPARENTING
// (`moveFolder`) is now implemented below. Manager-only at the UI layer
// (the Picker never renders a "Manage folder" menu); not schema-changing
// -- no new collection/field, no DB-level FK/constraint (this module's
// own established convention, see create-media-folders-schema.mjs's
// header: ownership/depth/cycle validation lives here in application
// code, not the database).
//
// Folder DELETION was deliberately NOT shipped in this pass: deleting a
// folder requires re-verifying zero files and zero child folders
// immediately before the delete, and Directus's REST API as used here
// (plain sequential requests, no transaction, no DB-level FK/constraint
// on this collection) cannot make that check-then-delete atomic -- a
// file move or folder create landing in the gap between the check and
// the delete would be silently orphaned. Shipping this safely needs one
// of: (1) a DB-level foreign key from `directus_files.folder_ref` and
// child `media_folders.parent_folder_id` onto the parent folder with
// `ON DELETE RESTRICT`, so the database itself refuses the delete if
// anything still references it, closing the race at the engine level
// instead of the application's check-then-act level -- the option that
// fits this app's existing Directus-REST-only architecture, since there
// is no raw Postgres connection available to this collection today
// (unlike `ELDRA_WORKSPACE_DB_URL` elsewhere) for a transactional RPC
// alternative; or (2) provisioning exactly that kind of direct DB access
// for this one operation, which is a larger architectural decision than
// this pass's scope. Either is a real schema/infra change, not an
// application-code fix -- not attempted here.
import { createError } from 'h3'
import { directusServiceRequest } from './directus'

export type MediaFolderRow = {
  id: string
  worldId: string
  parentFolderId: string | null
  name: string
  createdAt: string | null
}

// A reasonable, explicit cap -- not arbitrary: deep enough for the stated
// use case ("Maps / Region A / Region A - Detail" is 3 levels), shallow
// enough that no recursive operation here (depth walk, sibling-name scan)
// risks doing meaningfully unbounded work. `parent_folder_id`'s
// self-reference costs nothing extra to raise this later if needed.
export const MAX_FOLDER_DEPTH = 5
export const MAX_FOLDER_NAME_LENGTH = 80

function cleanText(value: unknown): string {
  return String(value ?? '').trim()
}

function normalizeFolder(row: any): MediaFolderRow {
  return {
    id: String(row?.id ?? ''),
    worldId: String(row?.world_id ?? ''),
    parentFolderId: row?.parent_folder_id === null || row?.parent_folder_id === undefined ? null : String(row.parent_folder_id),
    name: cleanText(row?.name),
    createdAt: row?.created_at ?? null
  }
}

// All folders for a World, flat -- the client builds the tree/breadcrumbs
// from this one list rather than this module issuing one request per
// level. A World's folder count is expected to be small (tens, not
// thousands); `limit: 1000` is a sanity ceiling, not a pagination scheme.
export async function listFolders(worldId: string): Promise<MediaFolderRow[]> {
  const res: any = await directusServiceRequest('/items/media_folders', {
    method: 'GET',
    query: {
      filter: { world_id: { _eq: Number(worldId) } },
      sort: 'name',
      limit: 1000,
      fields: 'id,world_id,parent_folder_id,name,created_at'
    }
  })

  const rows = Array.isArray(res?.data) ? res.data : []
  return rows.map(normalizeFolder)
}

// Exported for callers (upload.post.ts, move.post.ts) that only need a
// yes/no ownership check, not the full row -- same "404, not 403"
// cross-World convention as getFolder below.
export async function folderBelongsToWorld(worldId: string, folderId: string): Promise<boolean> {
  return Boolean(await getFolder(worldId, folderId))
}

// Fetches one folder AND validates it belongs to `worldId` in the same
// call -- a folder id that exists but belongs to a DIFFERENT World is
// treated identically to one that does not exist at all (same "404, not
// 403" convention index.delete.ts already uses for files), never
// confirming cross-World existence to a caller who only holds a
// capability in THIS World.
async function getFolder(worldId: string, folderId: string): Promise<MediaFolderRow | null> {
  try {
    const res: any = await directusServiceRequest(`/items/media_folders/${encodeURIComponent(folderId)}`, {
      method: 'GET',
      query: { fields: 'id,world_id,parent_folder_id,name,created_at' }
    })

    const row = res?.data
    if (!row) return null

    const folder = normalizeFolder(row)
    if (folder.worldId !== String(worldId)) return null

    return folder
  } catch {
    return null
  }
}

// Walks the parent chain to compute how many levels deep a given folder
// already is. Defensively bounded against a cycle that should never exist
// (reparenting is not implemented by this pass, so nothing can create
// one) -- this must never hang even if the data somehow contains one.
async function depthOf(worldId: string, folderId: string | null): Promise<number> {
  let depth = 0
  let currentId = folderId
  const seen = new Set<string>()

  while (currentId) {
    if (seen.has(currentId) || depth > MAX_FOLDER_DEPTH + 1) {
      throw createError({ statusCode: 500, statusMessage: 'Folder hierarchy is corrupted (cycle detected).' })
    }
    seen.add(currentId)

    const folder = await getFolder(worldId, currentId)
    if (!folder) {
      throw createError({ statusCode: 404, statusMessage: 'Parent folder not found in this world.' })
    }

    depth += 1
    currentId = folder.parentFolderId
  }

  return depth
}

function validateName(name: unknown): string {
  const cleaned = cleanText(name)

  if (!cleaned) {
    throw createError({ statusCode: 400, statusMessage: 'Folder name is required.' })
  }

  if (cleaned.length > MAX_FOLDER_NAME_LENGTH) {
    throw createError({ statusCode: 400, statusMessage: `Folder name must be ${MAX_FOLDER_NAME_LENGTH} characters or fewer.` })
  }

  return cleaned
}

// Same-parent duplicate-name behavior, defined consistently: a
// case-insensitive collision among siblings (same world + same parent) is
// rejected with a clear 409, rather than silently allowing two
// indistinguishable "Maps" folders side by side. `excludeFolderId` lets a
// rename check against every OTHER sibling without colliding with itself.
async function assertNoSiblingNameCollision(worldId: string, parentFolderId: string | null, name: string, excludeFolderId?: string) {
  const siblings = await listFolders(worldId)

  const collision = siblings.some((folder) =>
    folder.id !== excludeFolderId &&
    folder.parentFolderId === parentFolderId &&
    folder.name.toLowerCase() === name.toLowerCase()
  )

  if (collision) {
    throw createError({ statusCode: 409, statusMessage: `A folder named "${name}" already exists here.` })
  }
}

export async function createFolder(worldId: string, input: { name: string; parentFolderId?: string | null }): Promise<MediaFolderRow> {
  const name = validateName(input.name)
  const parentFolderId = input.parentFolderId ? cleanText(input.parentFolderId) : null

  if (parentFolderId) {
    const parent = await getFolder(worldId, parentFolderId)
    if (!parent) {
      throw createError({ statusCode: 404, statusMessage: 'Parent folder not found in this world.' })
    }
  }

  const parentDepth = await depthOf(worldId, parentFolderId)
  if (parentDepth + 1 > MAX_FOLDER_DEPTH) {
    throw createError({ statusCode: 400, statusMessage: `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.` })
  }

  await assertNoSiblingNameCollision(worldId, parentFolderId, name)

  const res: any = await directusServiceRequest('/items/media_folders', {
    method: 'POST',
    body: {
      world_id: Number(worldId),
      parent_folder_id: parentFolderId ? Number(parentFolderId) : null,
      name,
      created_at: new Date().toISOString()
    }
  })

  return normalizeFolder(res?.data)
}

// Reparenting is explicitly out of scope -- this updates `name` ONLY. A
// caller attempting to also change `parentFolderId` through this function
// would need a different, not-yet-built code path; there is no parameter
// here that could even express that by accident.
export async function renameFolder(worldId: string, folderId: string, name: unknown): Promise<MediaFolderRow> {
  const folder = await getFolder(worldId, folderId)
  if (!folder) {
    throw createError({ statusCode: 404, statusMessage: 'Folder not found in this world.' })
  }

  const cleaned = validateName(name)
  await assertNoSiblingNameCollision(worldId, folder.parentFolderId, cleaned, folderId)

  const res: any = await directusServiceRequest(`/items/media_folders/${encodeURIComponent(folderId)}`, {
    method: 'PATCH',
    body: { name: cleaned }
  })

  return normalizeFolder(res?.data)
}

// Moves ONE file to a folder (or back to Unfiled, `folderId: null`).
// Organization metadata only -- never a new file id, byte download/
// re-upload, URL change, or reference rewrite (every usage-tracking
// surface in media-usage.ts keys on file id, never on folder location).
// Caller is responsible for verifying the FILE's own World ownership
// (reuse media-usage.ts's verifyFileBelongsToWorld, same as every other
// file-scoped route already does) -- this function validates only the
// DESTINATION folder's ownership, which is the one check specific to
// folders.
export async function moveFileToFolder(worldId: string, fileId: string, folderId: string | null): Promise<void> {
  if (folderId) {
    const folder = await getFolder(worldId, folderId)
    if (!folder) {
      throw createError({ statusCode: 404, statusMessage: 'Destination folder not found in this world.' })
    }
  }

  await directusServiceRequest(`/files/${encodeURIComponent(fileId)}`, {
    method: 'PATCH',
    body: { folder_ref: folderId ? Number(folderId) : null }
  })
}

// How many levels below `folderId` its single deepest descendant sits
// (0 if it has no child folders at all). Walks the already-fetched flat
// `listFolders` result as a parent->children map rather than issuing one
// request per level -- same "a World's folder count is small" assumption
// `listFolders` itself documents.
function deepestDescendantRelativeDepth(allFolders: MediaFolderRow[], folderId: string): number {
  const byParent = new Map<string | null, MediaFolderRow[]>()
  for (const folder of allFolders) {
    const key = folder.parentFolderId
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key)!.push(folder)
  }

  let deepest = 0
  function walk(id: string, relativeDepth: number) {
    deepest = Math.max(deepest, relativeDepth)
    for (const child of byParent.get(id) || []) {
      walk(child.id, relativeDepth + 1)
    }
  }
  walk(folderId, 0)

  return deepest
}

// Moves a folder to a new parent (or to the top level, `newParentFolderId:
// null`). Only this folder's own `parent_folder_id` changes -- every file
// inside it keeps the exact same `folder_ref` (files point at a folder
// id, not a path, see moveFileToFolder's own comment), and every
// descendant folder keeps its existing `parent_folder_id` pointing at
// THIS folder, so the entire subtree moves as one unit with zero writes
// to anything other than the one row being reparented.
export async function moveFolder(worldId: string, folderId: string, newParentFolderId: string | null): Promise<MediaFolderRow> {
  const folder = await getFolder(worldId, folderId)
  if (!folder) {
    throw createError({ statusCode: 404, statusMessage: 'Folder not found in this world.' })
  }

  if (newParentFolderId === folderId) {
    throw createError({ statusCode: 400, statusMessage: 'A folder cannot be moved into itself.' })
  }

  // Cross-World destination is rejected via the exact same "404, not 403"
  // convention `getFolder` already enforces for every other folder
  // lookup -- a destination id that belongs to a DIFFERENT World is
  // indistinguishable here from one that does not exist at all, so this
  // never confirms the foreign folder's existence to the caller.
  if (newParentFolderId) {
    const destination = await getFolder(worldId, newParentFolderId)
    if (!destination) {
      throw createError({ statusCode: 404, statusMessage: 'Destination folder not found in this world.' })
    }
  }

  const allFolders = await listFolders(worldId)
  const byId = new Map(allFolders.map((row) => [row.id, row]))

  // Reject a move into any of the folder's OWN descendants -- walk the
  // destination's ancestor chain; if `folderId` itself appears anywhere
  // in it, the destination is a descendant of the folder being moved
  // (moving it there would detach the folder from the tree entirely, or
  // create a cycle once combined with this same operation). Self-check
  // above already covers `newParentFolderId === folderId` directly; this
  // covers every deeper case.
  let walkId = newParentFolderId
  const seen = new Set<string>()
  while (walkId) {
    if (walkId === folderId) {
      throw createError({ statusCode: 400, statusMessage: 'A folder cannot be moved into one of its own subfolders.' })
    }
    if (seen.has(walkId)) break
    seen.add(walkId)
    walkId = byId.get(walkId)?.parentFolderId ?? null
  }

  // Preserve MAX_FOLDER_DEPTH for the ENTIRE moved subtree, not just the
  // moved folder's own new depth -- a folder whose own new position is
  // fine can still push a descendant past the limit if that descendant's
  // existing relative depth is deep enough. `deepestDescendantRelativeDepth`
  // is 0 for a childless folder, so this reduces to the ordinary single-
  // folder check in that common case.
  const newParentDepth = await depthOf(worldId, newParentFolderId)
  const deepestRelativeDepth = deepestDescendantRelativeDepth(allFolders, folderId)
  if (newParentDepth + 1 + deepestRelativeDepth > MAX_FOLDER_DEPTH) {
    throw createError({
      statusCode: 400,
      statusMessage: `Moving this folder here would nest some of its contents more than ${MAX_FOLDER_DEPTH} levels deep.`
    })
  }

  await assertNoSiblingNameCollision(worldId, newParentFolderId, folder.name, folderId)

  const res: any = await directusServiceRequest(`/items/media_folders/${encodeURIComponent(folderId)}`, {
    method: 'PATCH',
    body: { parent_folder_id: newParentFolderId ? Number(newParentFolderId) : null }
  })

  return normalizeFolder(res?.data)
}
