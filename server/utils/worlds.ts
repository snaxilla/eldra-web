// Eldra World creation -- .github/docs/architecture/ownership-and-permissions.md
// (Revision 2) §5.3/§8.5/§10.1/§12 Phase 0+2. Worlds have historically been
// created directly in the Directus admin UI -- the architecture doc's own
// audit found no POST /api/worlds route at all (§2.5). This module is what
// makes World creation an Eldra use case instead of a Directus one; it is
// called from server/api/worlds/index.post.ts, which stays a thin route
// per this codebase's established server/api -> server/utils split.
//
// OWNERSHIP (architecture doc §12 Phase 2, §8.5, §10.1): a new World's
// owner is now recorded as a REAL world_memberships row (role: 'owner'),
// via server/utils/world-memberships.ts's createOwnerMembership -- not
// merely the `worlds.owner_id` column Phase 0 introduced. `owner_id` is
// STILL written below, for compatibility, per this task's own instruction
// ("retain owner_id only if required for compatibility... migration comes
// later"): nothing currently reads it back out for an authorization
// decision (server/utils/authorization.ts's resolvePrincipal reads
// world_memberships, not worlds.owner_id), but removing the column write
// now would be an unscoped, unrequested migration of every OTHER reader of
// `GET /api/worlds`'s response shape (server/api/worlds/index.get.ts still
// surfaces owner_id to the client). It stays until an explicitly-scoped
// future task retires it.
//
// Rules Platform: NOT touched. No `world_rules_config` row is created here
// -- absence is a legal, unconfigured state by that system's own design
// (world-configuration.md §3.3), and creating one preemptively here would
// be exactly the scope creep this task's NON-GOALS forbid.

import { directusServiceRequest } from './directus'
import { slugify } from './entity-factory'
import { createOwnerMembership } from './world-memberships'

export type WorldVisibility = 'private' | 'public'

export type WorldRecord = {
  id: string | number
  name: string
  slug: string
  system_key: string
  systemKey: string
  description: string
  visibility: string
  owner_id: string | null
  // Raw `directus_files` id, or null -- World-first sidebar header + custom
  // World banner pass. Needed (alongside the derived `_url` field below) so
  // renameWorld's own no-op/changed detection can compare the SUBMITTED
  // file id against the CURRENTLY STORED one without re-deriving it from a
  // URL string.
  banner_image: string | null
  banner_image_url: string | null
  // Still always null -- out of scope for this pass (CLAUDE.md's Scene
  // Graph-style "don't let one task's fix silently activate an unrelated
  // surface" rule: the `sidebar_image` column/column-usage, if any, belongs
  // to a future task, not this one).
  sidebar_image_url: string | null
}

// The only game system this codebase implements today (architecture doc
// §2.6: "every importer hardcodes systemKey: 'dnd5e'"). A caller may
// override it; this is the default for the common case, not an assumption
// baked into the write itself -- `system_key` remains the pluggable
// extension point CLAUDE.md describes.
const DEFAULT_SYSTEM_KEY = 'dnd5e'
const DEFAULT_VISIBILITY: WorldVisibility = 'private'

// Wildcard, not an itemized `fields` list -- `banner_image` is an ADDITIVE
// column (scripts/directus/alter-worlds-banner-image.mjs) that may not
// exist yet on a given Directus instance's schema. Directus rejects a
// `fields` request naming an unknown field outright (confirmed precedent:
// server/api/worlds/[id]/presentation/[pageKey].get.ts's own `fields: '*'`
// comment, and world-presentation-settings.ts), which would otherwise turn
// "the migration hasn't run here yet" into every create/getWorldById/
// renameWorld call 500ing -- including the pre-existing, banner-unrelated
// plain-name-rename path, since renameWorld calls getWorldById internally.
// A missing column just reads as undefined on the row, resolved by
// normalizeWorld exactly like "no banner set".
const WORLD_FIELDS = '*'

// Shared by both GET /api/worlds and POST /api/worlds (server/api/worlds/index.get.ts
// imports this too) so the two never drift into two different ideas of
// what a World looks like on the wire.
//
// `GET /api/worlds/:id` (server/api/worlds/[id]/index.get.ts, the route the
// sidebar/World Properties actually fetch through) does NOT call this --
// it spreads the raw Directus row directly with `fields=*` and derives
// `banner_image_url` itself. This function's own `banner_image_url` is
// only reached via createWorld/getWorldById/renameWorld (World creation,
// and World Properties' name+banner save path), but derives it the exact
// same way (`/api/assets/:id`) so the two never answer differently for
// the same row.
export function normalizeWorld(row: any): WorldRecord {
  return {
    id: row.id,
    name: row.name || 'Untitled World',
    slug: row.slug || '',
    system_key: row.system_key || row.systemKey || '',
    systemKey: row.system_key || row.systemKey || '',
    description: row.description || '',
    visibility: row.visibility || 'private',
    owner_id: row.owner_id ?? null,
    banner_image: row.banner_image ? String(row.banner_image) : null,
    banner_image_url: row.banner_image ? `/api/assets/${row.banner_image}` : null,
    sidebar_image_url: null
  }
}

async function worldSlugExists(slug: string): Promise<boolean> {
  const res = await directusServiceRequest('/items/worlds', {
    method: 'GET',
    query: {
      filter: { slug: { _eq: slug } },
      limit: 1,
      fields: 'id'
    }
  })

  return Array.isArray(res?.data) && res.data.length > 0
}

// World slugs are unique across the WHOLE `worlds` collection (schema:
// `is_unique: true` on `slug`, with no per-scope qualifier) -- unlike
// entity slugs, which are only unique per-world
// (server/utils/homebrew/index.ts's uniqueEntitySlug). This mirrors that
// function's shape (base -> -2 -> -3 ... on collision) without a worldId
// argument, since there is no narrower scope to check against.
async function uniqueWorldSlug(baseName: string): Promise<string> {
  const base = slugify(baseName) || 'world'
  let candidate = base
  let index = 2

  while (await worldSlugExists(candidate)) {
    candidate = `${base}-${index}`
    index++
  }

  return candidate
}

export type CreateWorldInput = {
  name: string
  description?: string | null
  systemKey?: string | null
  visibility?: string | null
  // The Principal creating the World -- becomes both the `owner_id` column
  // (compatibility, see OWNERSHIP above) and the real owner world_membership
  // row created below.
  ownerAccountId: string
}

// Validation of `name` (required, non-empty) is the route handler's job,
// matching this codebase's established convention (e.g.
// server/api/worlds/[id]/timelines/index.post.ts validates `title` before
// ever reaching its own persistence call) -- this function assumes a
// trimmed, non-empty name and focuses on the creation + defaulting logic
// itself.
export async function createWorld(input: CreateWorldInput): Promise<WorldRecord> {
  const name = input.name.trim()
  const slug = await uniqueWorldSlug(name)
  const systemKey = input.systemKey?.trim() || DEFAULT_SYSTEM_KEY
  const visibility: WorldVisibility = input.visibility === 'public' ? 'public' : DEFAULT_VISIBILITY
  const description = input.description?.trim() || null

  const res = await directusServiceRequest('/items/worlds', {
    method: 'POST',
    query: { fields: WORLD_FIELDS },
    body: {
      name,
      slug,
      system_key: systemKey,
      description,
      visibility,
      owner_id: input.ownerAccountId
    }
  })

  const world = normalizeWorld(res?.data ?? {})

  // Directus has no cross-collection transaction (established precedent:
  // reset-rules-platform.mjs's own design notes), so this is not atomic
  // with the write above -- if it throws, the World row exists without an
  // owner membership, and the request fails loudly (500) rather than
  // silently. That is the correct failure mode here: a World with no
  // recorded owner is a state worth surfacing, not swallowing.
  await createOwnerMembership(world.id, input.ownerAccountId)

  return world
}

// World Properties (rename) -- Game Admin -> World Properties -> change
// name -> Save. No column on `worlds` imposes an explicit length limit
// this codebase has ever declared (traced: no MAX_NAME/MAX_TITLE constant
// exists anywhere for a World-like name, and createWorld's own validation
// above is "required, non-empty" and nothing more). This cap is a safety
// ceiling against Directus's own default VARCHAR(255) column width -- it
// matches that default exactly rather than inventing an unrelated
// app-specific number, so a request this module accepts can never fail
// at the database layer for being too long.
export const MAX_WORLD_NAME_LENGTH = 255

export type WorldNotFoundError = { stage: 'not-found' }
export type WorldNameInvalidError = { stage: 'invalid-name'; reason: 'empty' | 'too-long' }
export type RenameWorldResult =
  | { ok: true; world: WorldRecord; changed: boolean }
  | ({ ok: false } & (WorldNotFoundError | WorldNameInvalidError))

// Reads exactly one World by id -- `GET /api/worlds/:id` (index.get.ts)
// instead fetches every World (`limit: 100`) and finds this one client-side,
// which `renameWorld` below has no reason to repeat just to read the
// CURRENT name for its own no-op check.
export async function getWorldById(worldId: string | number): Promise<WorldRecord | null> {
  const res: any = await directusServiceRequest(`/items/worlds/${encodeURIComponent(String(worldId))}`, {
    method: 'GET',
    query: { fields: WORLD_FIELDS }
  }).catch(() => null)

  const row = res?.data
  return row ? normalizeWorld(row) : null
}

// Renames a World's display `name` ONLY. Explicitly, by design, this never
// touches: `slug` (globally unique, generated once at creation -- see
// uniqueWorldSlug above; this World's own existing slug, and therefore
// every /article/:slug URL and any packageId/workspace key a human chose
// to match it, is untouched), `id` (every existing ID-based route,
// character/membership/media/map/content-binding foreign key keeps
// resolving exactly as before), and no other column. Duplicate names
// across different Worlds are explicitly ALLOWED -- the existing product
// policy, established by createWorld itself never checking name
// uniqueness (only `slug` has a uniqueness constraint) -- so this
// function does not invent a new restriction creation never had.
// No-op (see `changed` on the result): if neither the trimmed name nor
// (when submitted) the banner differ from what's currently stored, this
// skips the Directus write entirely rather than issuing a no-op PATCH.
//
// `options.bannerFileId` -- World-first sidebar header + custom World
// banner pass -- is the smallest extension to this existing name-only
// function rather than a second, parallel "update World" function:
//   - omitted (the default, and every pre-existing 2-arg call site/test)
//     -> `banner_image` is left completely untouched, never written.
//   - `null` -> explicit Remove: clears the stored banner reference. The
//     underlying file itself is never touched or deleted -- this column
//     only ever stores a reference, exactly like background_file_id.
//   - a file id string -> Choose/Change: stores that id. The caller
//     (server/api/worlds/[id]/index.patch.ts) is responsible for
//     validating the id (same-World ownership + supported image type,
//     reusing world-page-presentation.ts's existing validateBackgroundFile)
//     BEFORE calling this -- this function only writes what it's given,
//     matching how the page-presentation save route/util already split
//     that responsibility.
export async function renameWorld(
  worldId: string | number,
  rawName: string,
  options: { bannerFileId?: string | null } = {}
): Promise<RenameWorldResult> {
  const name = String(rawName ?? '').trim()

  if (!name) {
    return { ok: false, stage: 'invalid-name', reason: 'empty' }
  }
  if (name.length > MAX_WORLD_NAME_LENGTH) {
    return { ok: false, stage: 'invalid-name', reason: 'too-long' }
  }

  const current = await getWorldById(worldId)
  if (!current) {
    return { ok: false, stage: 'not-found' }
  }

  const nameChanged = current.name !== name
  const bannerSubmitted = Object.prototype.hasOwnProperty.call(options, 'bannerFileId') && options.bannerFileId !== undefined
  const bannerFileId = bannerSubmitted ? options.bannerFileId ?? null : null
  const bannerChanged = bannerSubmitted && current.banner_image !== bannerFileId

  if (!nameChanged && !bannerChanged) {
    return { ok: true, world: current, changed: false }
  }

  const body: Record<string, unknown> = {}
  if (nameChanged) body.name = name
  if (bannerChanged) body.banner_image = bannerFileId

  const res: any = await directusServiceRequest(`/items/worlds/${encodeURIComponent(String(worldId))}`, {
    method: 'PATCH',
    query: { fields: WORLD_FIELDS },
    body
  })

  return {
    ok: true,
    world: normalizeWorld(res?.data ?? { ...current, ...body }),
    changed: true
  }
}
