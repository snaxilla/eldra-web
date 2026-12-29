// World invite links (link / QR joining) -- orchestration. The atomic
// acceptance transaction lives in world-invite-link-atomic.ts; this module is
// everything around it: creating/listing/revoking links (GM side), the
// read-only preview, invite-gated Account creation, and the post-join
// character handoff.
//
// SCOPE. A link grants Player membership in ONE World and, optionally,
// active membership in one Campaign inside it. It never grants a higher
// role, never sends email (SMTP is not involved), and never claims a
// character: placing a character goes through assignCharacterPlacement and
// only for a character the joining Account already owns.
//
// TOKENS reuse the email-invitation primitives (world-invitations.ts):
// 32 random bytes, base64url; only the sha256 hash is stored, so the raw
// token exists only in the URL shown once at creation.
//
// Gated by the same INVITATIONS_ENABLED kill switch as email invitations
// (checked by every route).
import { createError } from 'h3'
import { directusServiceRequest } from './directus'
import { can, resolvePrincipalForAccountId } from './authorization'
import { getCampaignById } from './campaigns'
import { getPartyById } from './parties'
import { absentOrThrow } from './directus-row'
import { resolveAccountForIdentity } from './eldra-accounts'
import { OWNABLE_CHARACTER_ENTITY_TYPES } from './character-ownership'
import { assignCharacterPlacement, getEffectiveCharacterPlacement } from './character-campaign-placements'
import { acceptInviteLinkAtomic, claimInviteLinkRegistrationAtomic, type AcceptInviteLinkResult } from './world-invite-link-atomic'
import { uncachedReadClause } from './uncached-read'
import { buildAcceptUrl, generateRawToken, hashToken, isValidEmail, MIN_PASSWORD_LENGTH, normalizeInvitationEmail } from './world-invitations'
import { getWorldById } from './worlds'

const LINKS = 'world_invite_links'
const ACCEPTANCES = 'world_invite_link_acceptances'
const LINK_FIELDS = 'id,world_id,campaign_id,party_id,status,max_uses,accepted_count,created_by_account_id,created_at,expires_at,revoked_at'

export const INVITE_LINK_DEFAULT_MAX_USES = 8
export const INVITE_LINK_MAX_USES_CEILING = 50
export const INVITE_LINK_DEFAULT_EXPIRY_DAYS = 7
export const INVITE_LINK_MAX_EXPIRY_DAYS = 30

export type InviteLinkState = 'active' | 'revoked' | 'expired' | 'exhausted'

export type InviteLinkRecord = {
  id: string
  worldId: string
  campaignId: string | null
  partyId: string | null
  status: 'active' | 'revoked'
  state: InviteLinkState
  maxUses: number
  acceptedCount: number
  createdByAccountId: string
  createdAt: string
  expiresAt: string
  revokedAt: string | null
}

type Row = Record<string, unknown>
type DxList = { data?: Row[] }
type DxItem = { data?: Row }

// Directus/h3 errors carry statusCode and a nested errors[] message.
function errorInfo(error: unknown): { statusCode?: number; message: string } {
  const e = error as { statusCode?: number; message?: string; data?: { errors?: { message?: string }[] } } | null
  return { statusCode: e?.statusCode, message: String(e?.data?.errors?.[0]?.message ?? e?.message ?? '') }
}

// directusServiceRequest has no response type; these narrow it once.
const dxList = (path: string, options: Parameters<typeof directusServiceRequest>[1]) =>
  directusServiceRequest(path, options) as Promise<DxList>
const dxItem = (path: string, options: Parameters<typeof directusServiceRequest>[1]) =>
  directusServiceRequest(path, options) as Promise<DxItem>

function normalizeLink(row: Row, now: Date = new Date()): InviteLinkRecord {
  const status = row?.status === 'revoked' ? 'revoked' : 'active'
  const maxUses = Number(row?.max_uses ?? 1)
  const acceptedCount = Number(row?.accepted_count ?? 0)
  const expiresAt = String(row?.expires_at ?? '')
  const state: InviteLinkState =
    status === 'revoked' ? 'revoked'
      : new Date(expiresAt).getTime() <= now.getTime() ? 'expired'
        : acceptedCount >= maxUses ? 'exhausted'
          : 'active'

  return {
    id: String(row.id),
    worldId: String(row.world_id),
    campaignId: row.campaign_id ? String(row.campaign_id) : null,
    partyId: row.party_id ? String(row.party_id) : null,
    status,
    state,
    maxUses,
    acceptedCount,
    createdByAccountId: String(row.created_by_account_id ?? ''),
    createdAt: String(row.created_at ?? ''),
    expiresAt,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null
  }
}

// accepted_count and the acceptance rows are written through Postgres
// (world-invite-link-atomic.ts), which Directus's response cache does not see,
// so reads that must reflect them add a clause that matches every row but is
// unique per call and therefore always misses the cache (the same technique as
// scene-layer-objects.ts's freshClause). `field` must be a non-null string column.
const uncached = uncachedReadClause

async function findLinkByTokenHash(tokenHash: string): Promise<InviteLinkRecord | null> {
  const res = await dxList(`/items/${LINKS}`, {
    method: 'GET',
    query: { filter: { _and: [{ token_hash: { _eq: tokenHash } }, uncached('token_hash')] }, limit: 1, fields: LINK_FIELDS }
  })
  const row = Array.isArray(res?.data) ? res.data[0] : null
  return row ? normalizeLink(row) : null
}

async function hasAcceptance(linkId: string, accountId: string): Promise<boolean> {
  const res = await dxList(`/items/${ACCEPTANCES}`, {
    method: 'GET',
    query: { filter: { _and: [{ acceptance_key: { _eq: `${linkId}:${accountId}` } }, uncached('acceptance_key')] }, limit: 1, fields: 'id' }
  })
  return Array.isArray(res?.data) && res.data.length > 0
}

function clampInt(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw createError({ statusCode: 400, statusMessage: `${label} must be a whole number from ${min} to ${max}.` })
  }
  return n
}

// Validates that the destination belongs together AND is open. Used at
// creation; the atomic transaction repeats it at acceptance.
async function assertDestination(worldId: string, campaignId: string | null, partyId: string | null): Promise<void> {
  if (partyId && !campaignId) {
    throw createError({ statusCode: 400, statusMessage: 'A Party destination requires its Campaign.' })
  }
  if (!campaignId) return
  const campaign = await getCampaignById(worldId, campaignId)
  if (campaign.status === 'archived') {
    throw createError({ statusCode: 400, statusMessage: 'That Campaign is archived.' })
  }
  if (partyId) {
    const party = await getPartyById(worldId, campaignId, partyId)
    if (party.status === 'archived') {
      throw createError({ statusCode: 400, statusMessage: 'That Party is archived.' })
    }
  }
}

export type CreateInviteLinkInput = {
  campaignId?: unknown
  partyId?: unknown
  maxUses?: unknown
  expiresInDays?: unknown
}

// The caller (route) has already required `world.member.invite` in this
// World, and `world.campaign.manage` when a Campaign is targeted.
export async function createInviteLink(
  worldId: string | number,
  input: CreateInviteLinkInput,
  createdByAccountId: string
): Promise<{ link: InviteLinkRecord; url: string; token: string }> {
  const world = String(worldId)
  const campaignId = typeof input.campaignId === 'string' && input.campaignId ? input.campaignId : null
  const partyId = typeof input.partyId === 'string' && input.partyId ? input.partyId : null
  const maxUses = clampInt(input.maxUses, INVITE_LINK_DEFAULT_MAX_USES, 1, INVITE_LINK_MAX_USES_CEILING, 'Uses')
  const days = clampInt(input.expiresInDays, INVITE_LINK_DEFAULT_EXPIRY_DAYS, 1, INVITE_LINK_MAX_EXPIRY_DAYS, 'Expiry')

  await assertDestination(world, campaignId, partyId)

  const token = generateRawToken()
  const now = new Date()
  const res = await dxItem(`/items/${LINKS}`, {
    method: 'POST',
    query: { fields: LINK_FIELDS },
    body: {
      world_id: Number(world),
      campaign_id: campaignId,
      party_id: partyId,
      token_hash: hashToken(token),
      status: 'active',
      max_uses: maxUses,
      accepted_count: 0,
      registrations_used: 0,
      created_by_account_id: createdByAccountId,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      expires_at: new Date(now.getTime() + days * 86_400_000).toISOString()
    }
  })

  return { link: normalizeLink(res?.data ?? {}, now), url: buildAcceptUrl(token), token }
}

export async function listInviteLinks(worldId: string | number): Promise<InviteLinkRecord[]> {
  const res = await dxList(`/items/${LINKS}`, {
    method: 'GET',
    query: { filter: { _and: [{ world_id: { _eq: Number(worldId) } }, uncached('token_hash')] }, sort: ['-created_at'], limit: 100, fields: LINK_FIELDS }
  })
  const now = new Date()
  return (Array.isArray(res?.data) ? res.data : []).map((row) => normalizeLink(row, now))
}

// REVOKE stops FUTURE acceptances only. It never touches anyone who has
// already joined: their World/Campaign membership and acceptance record
// stand. Removing a member is a different action (members/campaign roster).
export async function revokeInviteLink(worldId: string | number, linkId: string): Promise<InviteLinkRecord> {
  const res = (await dxItem(`/items/${LINKS}/${linkId}`, {
    method: 'GET',
    query: { fields: LINK_FIELDS }
  }).catch(absentOrThrow)) as DxItem | null
  const row = res?.data ?? null
  if (!row || String(row.world_id) !== String(worldId)) {
    throw createError({ statusCode: 404, statusMessage: 'Invite link not found' })
  }
  if (row.status === 'revoked') return normalizeLink(row)

  const now = new Date().toISOString()
  const updated = await dxItem(`/items/${LINKS}/${linkId}`, {
    method: 'PATCH',
    query: { fields: LINK_FIELDS },
    body: { status: 'revoked', revoked_at: now, updated_at: now }
  })
  return normalizeLink(updated?.data ?? { ...row, status: 'revoked', revoked_at: now })
}

// --- Preview ---------------------------------------------------------------

export type InviteLinkPreviewReason = 'not-found' | 'expired' | 'revoked' | 'exhausted' | 'unavailable'

export type InviteLinkPreview =
  | {
      valid: true
      kind: 'link'
      worldId: string
      worldName: string
      campaignName: string | null
      partyName: string | null
      // True when the VIEWER's own Account already accepted: a resume.
      alreadyAccepted: boolean
    }
  | { valid: false; kind: 'link'; reason: InviteLinkPreviewReason }

// Returns null when the token is not a link at all (the caller then falls
// back to the email-invitation preview). NEVER mutates, and discloses only
// the World name and the destination's Campaign/Party NAMES -- never a
// roster, member, character or content.
export async function getInviteLinkPreview(rawToken: string, viewerAccountId: string | null): Promise<InviteLinkPreview | null> {
  const link = await findLinkByTokenHash(hashToken(String(rawToken ?? '').trim()))
  if (!link) return null

  const alreadyAccepted = viewerAccountId ? await hasAcceptance(link.id, viewerAccountId) : false
  if (!alreadyAccepted && link.state !== 'active') {
    return { valid: false, kind: 'link', reason: link.state }
  }

  const world = await getWorldById(link.worldId)
  if (!world) return { valid: false, kind: 'link', reason: 'unavailable' }

  let campaignName: string | null = null
  let partyName: string | null = null
  try {
    if (link.campaignId) {
      const campaign = await getCampaignById(link.worldId, link.campaignId)
      if (campaign.status === 'archived' && !alreadyAccepted) return { valid: false, kind: 'link', reason: 'unavailable' }
      campaignName = campaign.name
      if (link.partyId) partyName = (await getPartyById(link.worldId, link.campaignId, link.partyId)).name
    }
  } catch (error) {
    if (errorInfo(error).statusCode === 404) return { valid: false, kind: 'link', reason: 'unavailable' }
    throw error
  }

  return { valid: true, kind: 'link', worldId: link.worldId, worldName: world.name ?? `World ${link.worldId}`, campaignName, partyName, alreadyAccepted }
}

// --- Issuer authority -------------------------------------------------------

// Policy for a link whose issuer has since lost authority: the link STOPS
// WORKING for new acceptances (fail closed); people who already accepted are
// unaffected. Re-checked on every join and every registration.
async function issuerStillAuthorized(link: InviteLinkRecord): Promise<boolean> {
  const principal = await resolvePrincipalForAccountId(link.createdByAccountId)
  if (!principal) return false
  const scope = { kind: 'world', worldId: link.worldId } as const
  if (!can(principal, 'world.member.invite', scope)) return false
  if (link.campaignId && !can(principal, 'world.campaign.manage', scope)) return false
  return true
}

// --- Join (explicit acceptance) ---------------------------------------------

export type JoinInviteLinkResult =
  | Extract<AcceptInviteLinkResult, { ok: true }>
  | { ok: false; reason: 'not-found' | 'revoked' | 'expired' | 'exhausted' | 'destination-unavailable' | 'issuer-unavailable' | 'account-inactive'; message: string }

export async function joinInviteLink(rawToken: string, accountId: string): Promise<JoinInviteLinkResult> {
  const tokenHash = hashToken(String(rawToken ?? '').trim())
  const link = await findLinkByTokenHash(tokenHash)
  if (!link) return { ok: false, reason: 'not-found', message: 'This invite link is not valid.' }

  // A previous acceptance resumes without re-checking the issuer; the
  // atomic call handles that path itself, before any availability check.
  const resuming = await hasAcceptance(link.id, accountId)
  if (!resuming && !(await issuerStillAuthorized(link))) {
    return { ok: false, reason: 'issuer-unavailable', message: 'This invite link is no longer active.' }
  }

  const result = await acceptInviteLinkAtomic({ tokenHash, accountId, verifiedIssuerAccountId: link.createdByAccountId })
  if (!result.ok) {
    if (result.reason === 'persistence-unconfigured' || result.reason === 'persistence-failure') {
      console.error('[world-invite-links] atomic acceptance unavailable:', result.message)
      throw createError({ statusCode: 503, statusMessage: 'Joining is temporarily unavailable. Please try again shortly.' })
    }
    return result
  }

  // The grants were written through Postgres, which Directus's response cache
  // does not see. Authorization membership reads bypass that cache on every
  // instance (uncached-read.ts), so no cache clearing is needed or attempted.
  return result
}

// --- Invite-gated Account creation -----------------------------------------

export type RegisterViaInviteLinkResult =
  | { ok: true; email: string }
  | { ok: false; reason: 'not-found' | 'expired' | 'revoked' | 'exhausted' | 'unavailable' | 'invalid-input' | 'allowance-used'; message: string }

// Creates an Eldra Account ONLY for the holder of a currently-open link --
// there is no open registration. It does NOT join, does NOT consume a use
// and does NOT mark the email verified (nobody proved control of it): the
// caller signs in normally afterwards and then presses Join. If the link
// fills up in between, the Account still exists and can sign in; nothing is
// half-granted. Mirrors redeemInvitation's Directus user creation, minus its
// email-bound claim/lease machinery (not needed: no per-recipient state).
export async function registerViaInviteLink(
  rawToken: string,
  input: { displayName: unknown; email: unknown; password: unknown }
): Promise<RegisterViaInviteLinkResult> {
  const displayName = String(input?.displayName ?? '').trim()
  const email = normalizeInvitationEmail(String(input?.email ?? ''))
  const password = String(input?.password ?? '')

  if (!displayName) return { ok: false, reason: 'invalid-input', message: 'Display name is required.' }
  if (!isValidEmail(email)) return { ok: false, reason: 'invalid-input', message: 'Enter a valid email address.' }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, reason: 'invalid-input', message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }
  }

  const link = await findLinkByTokenHash(hashToken(String(rawToken ?? '').trim()))
  if (!link) return { ok: false, reason: 'not-found', message: 'This invite link is not valid.' }
  if (link.state !== 'active') {
    return { ok: false, reason: link.state, message: 'This invite link can no longer be used.' }
  }
  if (!(await issuerStillAuthorized(link))) {
    return { ok: false, reason: 'unavailable', message: 'This invite link is no longer active.' }
  }

  // Claim a provisioning slot first (durable, atomic, never refunded). This
  // is separate from accepted_count: registering never consumes a join.
  const slot = await claimInviteLinkRegistrationAtomic({ tokenHash: hashToken(String(rawToken ?? '').trim()) })
  if (!slot.ok) {
    if (slot.reason === 'persistence-unconfigured' || slot.reason === 'persistence-failure') {
      console.error('[world-invite-links] registration allowance unavailable:', slot.message)
      throw createError({ statusCode: 503, statusMessage: 'Sign-up is temporarily unavailable. Please try again shortly.' })
    }
    if (slot.reason === 'allowance-used') {
      return { ok: false, reason: 'allowance-used', message: 'This invite link has reached its sign-up limit. Ask your GM for a new link.' }
    }
    return { ok: false, reason: slot.reason, message: 'This invite link can no longer be used.' }
  }

  try {
    const res = await dxItem('/users', {
      method: 'POST',
      query: { fields: 'id' },
      body: { email, password, first_name: displayName }
    })
    const userId = String(res?.data?.id ?? '')
    if (!userId) throw new Error('Directus user creation returned no user id')
    await resolveAccountForIdentity({ provider: 'directus', providerSubject: userId, displayName })
  } catch (error) {
    const info = errorInfo(error)
    // An email that already has an Account is NOT reported as such (that
    // would let a link holder probe for registered emails). The caller gets
    // the same answer as for a new Account and signs in with the password
    // they typed; if it belongs to someone else, that sign-in simply fails.
    // Nothing about the existing Account is read, reused or changed.
    if (info.message.toLowerCase().includes('unique')) {
      return { ok: true, email }
    }
    console.error('[world-invite-links] account creation failed:', info.statusCode ?? info.message ?? 'unknown error')
    throw createError({ statusCode: 502, statusMessage: 'We could not create your account. Please try again.' })
  }

  return { ok: true, email }
}

// --- Character handoff ------------------------------------------------------

export type OnboardingCharacter = { id: string; title: string; placedHere: boolean; partyId: string | null }

// Characters THIS Account owns in the link's World that may be placed into
// the link's Campaign: unplaced, or already in that Campaign. A character
// placed in another Campaign is never offered (moving it is a manager
// action), and nobody else's character is ever listed.
export async function listOnboardingCharacters(
  link: InviteLinkRecord,
  accountId: string
): Promise<OnboardingCharacter[]> {
  if (!link.campaignId) return []
  const res = await dxList('/items/entities', {
    method: 'GET',
    query: {
      filter: {
        _and: [
          { world_id: { _eq: Number(link.worldId) } },
          { entity_type: { _in: [...OWNABLE_CHARACTER_ENTITY_TYPES] } },
          { owner_account_id: { _eq: accountId } }
        ]
      },
      fields: 'id,title',
      limit: 100
    }
  })

  const rows = Array.isArray(res?.data) ? res.data : []
  const out: OnboardingCharacter[] = []
  for (const row of rows) {
    const placement = await getEffectiveCharacterPlacement(link.worldId, String(row.id))
    if (placement && placement.campaignId !== link.campaignId) continue
    out.push({ id: String(row.id), title: String(row.title ?? ''), placedHere: Boolean(placement), partyId: placement?.partyId ?? null })
  }
  return out
}

// Resolves the link for an Account that has ACCEPTED it, or null. The only
// door into onboarding: acceptance is what proves the Account may be here.
export async function resolveAcceptedLink(rawToken: string, accountId: string): Promise<InviteLinkRecord | null> {
  const link = await findLinkByTokenHash(hashToken(String(rawToken ?? '').trim()))
  if (!link || !(await hasAcceptance(link.id, accountId))) return null
  return link
}

export async function placeOwnCharacterFromInvite(rawToken: string, accountId: string, characterId: string): Promise<{ partyId: string | null }> {
  const link = await resolveAcceptedLink(rawToken, accountId)
  if (!link) throw createError({ statusCode: 403, statusMessage: 'Join this invite before choosing a character.' })
  if (!link.campaignId) throw createError({ statusCode: 400, statusMessage: 'This invite has no Campaign to place a character in.' })

  const eligible = await listOnboardingCharacters(link, accountId)
  if (!eligible.some((character) => character.id === String(characterId))) {
    // Not yours, not a Player Character, or placed elsewhere -- one answer.
    throw createError({ statusCode: 403, statusMessage: 'That character cannot be placed from this invite.' })
  }

  // assignCharacterPlacement re-validates everything (owner is a current
  // Campaign member, Campaign/Party open). The actor is the Account itself.
  await assignCharacterPlacement(link.worldId, characterId, link.campaignId, link.partyId, accountId)
  return { partyId: link.partyId }
}
