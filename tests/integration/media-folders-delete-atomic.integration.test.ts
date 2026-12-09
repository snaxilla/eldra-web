// Real Directus + PostgreSQL integration tests -- GALLERY, FINISH SAFE
// FOLDER DELETE.
//
// Runs against a DISPOSABLE Directus + Postgres pair only (a real
// directus/directus:11.12.0 instance, matching production's version, over
// a throwaway postgres:16 database) -- never production, never the live
// dev Directus database. See this round's own Final Report for exactly
// how the disposable pair used to author/verify this file was created and
// torn down (a self-provisioned docker compose pair, not the
// `eldra-passa-disposable-*` containers left over from an earlier round).
//
// WHY THIS FILE EXISTS: server/utils/media-folders.ts's `deleteFolder`
// pre-checks zero files/child-folders at the application layer, but that
// check-then-delete can never be atomic over Directus's plain sequential
// REST API (no transaction) -- a file move or child-folder create landing
// in the gap between the check and the DELETE would silently orphan a
// reference. The actual safety guarantee is a DB-level restrictive
// foreign key added by scripts/directus/add-media-folders-restrict-fk.mjs.
// A prior round's own copy of that script admitted it had "been run and
// verified ONLY against a disposable fixture... the fixture only
// simulates the resulting FK-violation error shape; the raw SQL itself
// has NOT been executed against any real Postgres" -- i.e. the guarantee
// was never actually proven. This file proves it for real: every
// assertion below goes through the REAL `deleteFolder`/`createFolder`/
// `moveFileToFolder`/`listFolders` functions, which make REAL HTTP calls
// through `directusServiceRequest` to a REAL Directus instance, which
// issues REAL SQL against a REAL Postgres database carrying the REAL
// restrictive FK (applied via the real migration script, with
// `--confirm`, not simulated).
//
// REQUIRES, all pointing at the SAME disposable instance:
//   MEDIA_FOLDERS_TEST_DIRECTUS_URL   e.g. http://127.0.0.1:18056
//   MEDIA_FOLDERS_TEST_DIRECTUS_TOKEN a static admin token on that instance
//   MEDIA_FOLDERS_TEST_DB_URL         e.g. postgresql://user:pass@127.0.0.1:18066/db
// (admin Postgres access, used ONLY for this file's own setup/teardown and
// its own direct verification reads -- never imported by, or reachable
// from, the module under test, same separation
// character-resource-atomic.integration.test.ts's own header documents).
//
// That Directus instance must already have: the media_folders /
// directus_files.folder_ref schema (scripts/directus/create-media-folders-schema.mjs)
// and the two restrictive foreign keys (scripts/directus/add-media-folders-restrict-fk.mjs
// --confirm) actually applied. Run via `pnpm run test:integration`, never
// as part of the ordinary `pnpm run test` (see vitest.integration.config.ts).
//
// TESTABILITY NOTE: server/utils/media-folders.ts -> server/utils/directus.ts
// reference `useRuntimeConfig`/`createError`/`getCookie`/`setCookie`/`$fetch`
// as bare Nitro/ofetch auto-import globals, never explicitly imported --
// they only resolve inside a real Nuxt/Nitro runtime. Outside of one (this
// file), Vitest/esbuild transpile that source as-is with no unimport
// transform, so those bare identifiers fall through to ordinary JS global
// scope lookup. Shimming them onto `globalThis` BEFORE importing anything
// that transitively imports directus.ts is sufficient to make the REAL
// production code run against a REAL network target -- this is
// test-harness-only scaffolding; no production file's import style
// changes.
import { createError, getCookie, setCookie } from 'h3'
import { $fetch } from 'ofetch'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from 'pg'

;(globalThis as any).createError = createError
;(globalThis as any).getCookie = getCookie
;(globalThis as any).setCookie = setCookie
;(globalThis as any).$fetch = $fetch
;(globalThis as any).useRuntimeConfig = () => ({ public: {}, directusToken: '' })

const DIRECTUS_URL = process.env.MEDIA_FOLDERS_TEST_DIRECTUS_URL
const DIRECTUS_TOKEN = process.env.MEDIA_FOLDERS_TEST_DIRECTUS_TOKEN
const DATABASE_URL = process.env.MEDIA_FOLDERS_TEST_DB_URL

if (!DIRECTUS_URL || !DIRECTUS_TOKEN || !DATABASE_URL) {
  throw new Error(
    'MEDIA_FOLDERS_TEST_DIRECTUS_URL / MEDIA_FOLDERS_TEST_DIRECTUS_TOKEN / MEDIA_FOLDERS_TEST_DB_URL ' +
    'are not all set -- these are real integration tests against a disposable Directus + Postgres ' +
    'pair and cannot run without one. See this file\'s own header.'
  )
}

// getRuntimeDirectusConfig() (server/utils/directus.ts) reads process.env
// at CALL time, inside the function -- set before any call happens, which
// is all that matters; it does not need to be set before module load.
process.env.DIRECTUS_URL = DIRECTUS_URL
process.env.DIRECTUS_TOKEN = DIRECTUS_TOKEN

let admin: Client

async function createFileViaDirectus(title: string): Promise<string> {
  // A real directus_files row, created the same way the app's own upload
  // path would produce one -- via Directus's own /files endpoint (plain
  // text upload), not a direct SQL insert, so it is exactly the kind of
  // row Directus itself considers valid.
  const form = new FormData()
  form.append('file', new Blob([`content for ${title}`], { type: 'text/plain' }), `${title}.txt`)
  form.append('title', title)

  const res = await fetch(`${DIRECTUS_URL}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${DIRECTUS_TOKEN}` },
    body: form
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`Failed to create file: ${JSON.stringify(json)}`)
  return String(json.data.id)
}

async function readFolderRefForFile(fileId: string): Promise<string | null> {
  const res = await admin.query('SELECT folder_ref FROM directus_files WHERE id = $1', [fileId])
  return res.rows[0]?.folder_ref ?? null
}

async function readParentForFolder(folderId: string): Promise<string | null | undefined> {
  const res = await admin.query('SELECT parent_folder_id FROM media_folders WHERE id = $1', [folderId])
  return res.rows[0]?.parent_folder_id ?? undefined // undefined = row gone entirely
}

beforeEach(async () => {
  if (!admin) {
    admin = new Client({ connectionString: DATABASE_URL })
    await admin.connect()
  }

  // Fresh, isolated rows for every test.
  await admin.query('DELETE FROM directus_files')
  await admin.query('DELETE FROM media_folders')
})

afterAll(async () => {
  if (admin) await admin.end()
})

const WORLD_ID = '777'

describe('deleteFolder -- through the real Eldra -> Directus -> Postgres route', () => {
  it('(a) an empty folder deletes successfully', async () => {
    const { createFolder, deleteFolder, listFolders } = await import('../../server/utils/media-folders')

    const folder = await createFolder(WORLD_ID, { name: 'Empty Folder' })
    await deleteFolder(WORLD_ID, folder.id)

    const after = await listFolders(WORLD_ID)
    expect(after.find((f) => f.id === folder.id)).toBeUndefined()
  })

  it('(b) a folder containing a file is blocked, with the named 409, and nothing changes', async () => {
    const { createFolder, deleteFolder, moveFileToFolder, listFolders } = await import('../../server/utils/media-folders')

    const folder = await createFolder(WORLD_ID, { name: 'Has A File' })
    const fileId = await createFileViaDirectus('file-in-folder')
    await moveFileToFolder(WORLD_ID, fileId, folder.id)

    await expect(deleteFolder(WORLD_ID, folder.id)).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('still contains')
    })

    const after = await listFolders(WORLD_ID)
    expect(after.find((f) => f.id === folder.id)).toBeDefined()
    expect(await readFolderRefForFile(fileId)).toBe(Number(folder.id))
  })

  it('(c) a folder containing a child folder is blocked, with the named 409, and nothing changes', async () => {
    const { createFolder, deleteFolder, listFolders } = await import('../../server/utils/media-folders')

    const parent = await createFolder(WORLD_ID, { name: 'Has A Child' })
    const child = await createFolder(WORLD_ID, { name: 'Child', parentFolderId: parent.id })

    await expect(deleteFolder(WORLD_ID, parent.id)).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: expect.stringContaining('still contains')
    })

    const after = await listFolders(WORLD_ID)
    expect(after.find((f) => f.id === parent.id)).toBeDefined()
    expect(after.find((f) => f.id === child.id)?.parentFolderId).toBe(parent.id)
  })

  it('(d) RACE: a file is attached during the window between the pre-check and the real DELETE reaching Directus -- the delete must lose, the folder must survive, the file must stay linked', async () => {
    const mediaFolders = await import('../../server/utils/media-folders')
    const directusModule = await import('../../server/utils/directus')
    const { createFolder, moveFileToFolder, listFolders } = mediaFolders

    const folder = await createFolder(WORLD_ID, { name: 'Race Target (file)' })
    const fileId = await createFileViaDirectus('file-attached-during-race')

    // Pause ONLY the DELETE on this exact folder's media_folders row.
    // Every other call -- the pre-check GETs, the eventual real DELETE
    // once released -- hits the real network unmodified.
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve })

    const realRequest = directusModule.directusServiceRequest
    const spy = vi.spyOn(directusModule, 'directusServiceRequest').mockImplementation(async (path: string, options: any = {}) => {
      if (path === `/items/media_folders/${encodeURIComponent(folder.id)}` && options?.method === 'DELETE') {
        await deleteGate
      }
      return realRequest(path, options)
    })

    try {
      const deletePromise = mediaFolders.deleteFolder(WORLD_ID, folder.id)

      // Give deleteFolder's own pre-check (listFolders + files count) time
      // to actually complete and see the folder as empty, BEFORE the
      // competing write lands -- this is the real race window the FK must
      // close, not application-level timing.
      await new Promise((resolve) => setTimeout(resolve, 150))
      await moveFileToFolder(WORLD_ID, fileId, folder.id)

      releaseDelete()

      await expect(deletePromise).rejects.toMatchObject({ statusCode: 409 })

      const after = await listFolders(WORLD_ID)
      expect(after.find((f) => f.id === folder.id)).toBeDefined()
      expect(await readFolderRefForFile(fileId)).toBe(Number(folder.id))
    } finally {
      spy.mockRestore()
    }
  })

  it('(e) RACE: a child folder is created during the window between the pre-check and the real DELETE reaching Directus -- the delete must lose, the parent must survive, the child must stay linked', async () => {
    const mediaFolders = await import('../../server/utils/media-folders')
    const directusModule = await import('../../server/utils/directus')
    const { createFolder, listFolders } = mediaFolders

    const parent = await createFolder(WORLD_ID, { name: 'Race Target (child)' })

    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve })

    const realRequest = directusModule.directusServiceRequest
    const spy = vi.spyOn(directusModule, 'directusServiceRequest').mockImplementation(async (path: string, options: any = {}) => {
      if (path === `/items/media_folders/${encodeURIComponent(parent.id)}` && options?.method === 'DELETE') {
        await deleteGate
      }
      return realRequest(path, options)
    })

    try {
      const deletePromise = mediaFolders.deleteFolder(WORLD_ID, parent.id)

      await new Promise((resolve) => setTimeout(resolve, 150))
      const child = await mediaFolders.createFolder(WORLD_ID, { name: 'Child Created Mid-Race', parentFolderId: parent.id })

      releaseDelete()

      await expect(deletePromise).rejects.toMatchObject({ statusCode: 409 })

      const after = await listFolders(WORLD_ID)
      expect(after.find((f) => f.id === parent.id)).toBeDefined()
      expect(after.find((f) => f.id === child.id)?.parentFolderId).toBe(parent.id)
    } finally {
      spy.mockRestore()
    }
  })

  it('(f) REVERSE RACE: the delete wins first -- a subsequent attempt to attach a file to, or create a child under, the now-deleted folder fails cleanly, and leaves no orphaned row', async () => {
    const { createFolder, deleteFolder, moveFileToFolder } = await import('../../server/utils/media-folders')

    const folder = await createFolder(WORLD_ID, { name: 'Deleted First (file)' })
    await deleteFolder(WORLD_ID, folder.id)
    expect(await readParentForFolder(folder.id)).toBeUndefined()

    const fileId = await createFileViaDirectus('file-after-delete-won')
    await expect(moveFileToFolder(WORLD_ID, fileId, folder.id)).rejects.toBeTruthy()
    // moveFileToFolder's own destination-ownership check 404s before ever
    // reaching Directus for a folder id that no longer exists in this
    // World -- confirms the application layer, not just the FK, refuses
    // this. Either way, no orphan:
    expect(await readFolderRefForFile(fileId)).toBeNull()

    const parentFolder = await createFolder(WORLD_ID, { name: 'Deleted First (parent for child)' })
    await deleteFolder(WORLD_ID, parentFolder.id)

    // createFolder's own parent-ownership check ALSO 404s before reaching
    // Directus for a deleted parent id -- same "app layer refuses before
    // the FK is even asked" outcome. Directly exercise the FK itself by
    // going around the application layer, straight at Directus's REST
    // API, to prove the DATABASE independently refuses it too (not just
    // this function's own pre-check):
    const res = await fetch(`${DIRECTUS_URL}/items/media_folders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${DIRECTUS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        world_id: Number(WORLD_ID),
        parent_folder_id: Number(parentFolder.id),
        name: 'Orphan Attempt',
        created_at: new Date().toISOString()
      })
    })
    expect(res.ok).toBe(false)

    const orphanCheck = await admin.query('SELECT 1 FROM media_folders WHERE parent_folder_id = $1', [parentFolder.id])
    expect(orphanCheck.rowCount).toBe(0)
  })
})
