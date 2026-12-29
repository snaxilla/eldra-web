// Atomic acceptance of a World invite link (link / QR joining).
//
// ONE Postgres transaction does everything that must be all-or-nothing:
// re-validate the link, grant World membership (insert-if-missing, never an
// update, so a higher role is neither downgraded nor granted), grant the
// optional Campaign membership, record the per-Account acceptance and bump
// the use count. The link row is locked FOR UPDATE first, which serialises
// every concurrent acceptance of the same link: the use-limit check and the
// distinct-Account check cannot interleave.
//
// AVAILABILITY vs ACCEPTANCE. A link's availability (active, unexpired,
// accepted_count < max_uses) is separate from an Account's acceptance of it.
// One Account accepting never closes the link for anyone else; it only adds
// one distinct acceptance row and one to accepted_count. An Account that has
// ALREADY accepted resumes without any write -- even if the link has since
// been revoked, expired or filled -- and is told its CURRENT live membership
// state, so access a manager removed afterwards is never silently restored.
//
// BUSINESS RULES ARE REPEATED, NOT BYPASSED. The Campaign-membership rules
// of campaigns.ts's addCampaignMember (Account active, World member,
// Campaign in this World and not archived, no duplicate active row) are
// re-applied here in SQL because the writes must share this transaction; the
// Party rule of assignCharacterPlacement (Party in that Campaign, not
// archived) is checked here for the link's destination. Placing a CHARACTER
// is not done here at all -- it stays in assignCharacterPlacement.
//
// Uses the invitations writer role (ELDRA_INVITATIONS_DB_URL); see
// scripts/directus/create-invitations-writer-role.mjs for the exact grants.
import { randomUUID } from 'node:crypto'
import { getInvitationsPool, withInvitationsPersistenceFailureHandling, type InvitationsPersistenceFailure } from './world-invitation-atomic'

export type AcceptInviteLinkFailureReason =
  | 'not-found'
  | 'revoked'
  | 'expired'
  | 'exhausted'
  | 'destination-unavailable'
  | 'issuer-unavailable'
  | 'account-inactive'

export type AcceptInviteLinkSuccess = {
  ok: true
  // True when this Account had accepted before this call (a resume): no
  // write happened and nothing was restored.
  alreadyAccepted: boolean
  linkId: string
  worldId: string
  campaignId: string | null
  partyId: string | null
  // CURRENT live state, read inside the same transaction.
  worldRole: string | null
  campaignMember: boolean
  worldMembershipCreated: boolean
  campaignMembershipCreated: boolean
}

export type AcceptInviteLinkResult =
  | AcceptInviteLinkSuccess
  | { ok: false; reason: AcceptInviteLinkFailureReason; message: string }
  | InvitationsPersistenceFailure

const MESSAGES: Record<AcceptInviteLinkFailureReason, string> = {
  'not-found': 'This invite link is not valid.',
  revoked: 'This invite link has been revoked.',
  expired: 'This invite link has expired.',
  exhausted: 'This invite link has reached its limit.',
  'destination-unavailable': 'This invite link’s destination is no longer available.',
  'issuer-unavailable': 'This invite link is no longer active.',
  'account-inactive': 'This account cannot join right now.'
}

function refuse(reason: AcceptInviteLinkFailureReason): { ok: false; reason: AcceptInviteLinkFailureReason; message: string } {
  return { ok: false, reason, message: MESSAGES[reason] }
}

export async function acceptInviteLinkAtomic(input: {
  tokenHash: string
  accountId: string
  // The link's issuer, whose CURRENT authority the caller verified
  // immediately before this call. If the row now names someone else the
  // check no longer applies, so the call refuses rather than trusting it.
  verifiedIssuerAccountId: string
  now?: Date
}): Promise<AcceptInviteLinkResult> {
  return await withInvitationsPersistenceFailureHandling(async (): Promise<AcceptInviteLinkResult> => {
    const now = input.now ?? new Date()
    const nowIso = now.toISOString()
    const client = await getInvitationsPool().connect()

    try {
      await client.query('BEGIN')

      const linkRes = await client.query(
        `SELECT id, world_id, campaign_id, party_id, status, max_uses, accepted_count, created_by_account_id, expires_at
         FROM world_invite_links WHERE token_hash = $1 FOR UPDATE`,
        [input.tokenHash]
      )
      if ((linkRes.rowCount ?? 0) === 0) {
        await client.query('ROLLBACK')
        return refuse('not-found')
      }
      const link = linkRes.rows[0]
      const worldId = Number(link.world_id)
      const campaignId: string | null = link.campaign_id ?? null
      const partyId: string | null = link.party_id ?? null
      const acceptanceKey = `${link.id}:${input.accountId}`

      const readLiveState = async () => {
        const world = await client.query('SELECT role FROM world_memberships WHERE world_id = $1 AND account_id = $2', [worldId, input.accountId])
        let campaignMember = false
        if (campaignId) {
          const cm = await client.query(
            `SELECT 1 FROM campaign_memberships WHERE campaign_id = $1 AND account_id = $2 AND status = 'active'`,
            [campaignId, input.accountId]
          )
          campaignMember = (cm.rowCount ?? 0) > 0
        }
        return { worldRole: (world.rows[0]?.role as string | undefined) ?? null, campaignMember }
      }

      // RESUME: this Account already holds an acceptance. Read-only.
      const prior = await client.query('SELECT 1 FROM world_invite_link_acceptances WHERE acceptance_key = $1', [acceptanceKey])
      if ((prior.rowCount ?? 0) > 0) {
        const live = await readLiveState()
        await client.query('COMMIT')
        return {
          ok: true, alreadyAccepted: true, linkId: String(link.id), worldId: String(worldId), campaignId, partyId,
          ...live, worldMembershipCreated: false, campaignMembershipCreated: false
        }
      }

      if (link.status !== 'active') {
        await client.query('ROLLBACK')
        return refuse('revoked')
      }
      if (new Date(link.expires_at).getTime() <= now.getTime()) {
        await client.query('ROLLBACK')
        return refuse('expired')
      }
      if (Number(link.accepted_count) >= Number(link.max_uses)) {
        await client.query('ROLLBACK')
        return refuse('exhausted')
      }

      // Issuer authority. The caller checked the capability; here the row
      // must still name that issuer, and the issuer must still be a member
      // of this World (a removed issuer's links stop working).
      const issuerMember = String(link.created_by_account_id) === input.verifiedIssuerAccountId
        ? await client.query('SELECT 1 FROM world_memberships WHERE world_id = $1 AND account_id = $2', [worldId, link.created_by_account_id])
        : { rowCount: 0 }
      if ((issuerMember.rowCount ?? 0) === 0) {
        await client.query('ROLLBACK')
        return refuse('issuer-unavailable')
      }

      const account = await client.query('SELECT status FROM eldra_accounts WHERE id = $1', [input.accountId])
      if (account.rows[0]?.status !== 'active') {
        await client.query('ROLLBACK')
        return refuse('account-inactive')
      }

      // Destination: World, Campaign and Party must still belong together.
      if (campaignId) {
        const campaign = await client.query('SELECT world_id, status FROM campaigns WHERE id = $1', [campaignId])
        if ((campaign.rowCount ?? 0) === 0 || Number(campaign.rows[0].world_id) !== worldId || campaign.rows[0].status === 'archived') {
          await client.query('ROLLBACK')
          return refuse('destination-unavailable')
        }
        if (partyId) {
          const party = await client.query('SELECT campaign_id, world_id, status FROM parties WHERE id = $1', [partyId])
          const row = party.rows[0]
          if (!row || String(row.campaign_id) !== String(campaignId) || Number(row.world_id) !== worldId || row.status === 'archived') {
            await client.query('ROLLBACK')
            return refuse('destination-unavailable')
          }
        }
      } else if (partyId) {
        await client.query('ROLLBACK')
        return refuse('destination-unavailable')
      }

      // World membership: insert only if none exists. Never UPDATE.
      const existingWorld = await client.query('SELECT role FROM world_memberships WHERE world_id = $1 AND account_id = $2', [worldId, input.accountId])
      let worldMembershipCreated = false
      if ((existingWorld.rowCount ?? 0) === 0) {
        await client.query(
          `INSERT INTO world_memberships (id, world_id, account_id, role, created_at, updated_at) VALUES ($1, $2, $3, 'player', $4, $4)`,
          [randomUUID(), worldId, input.accountId, nowIso]
        )
        worldMembershipCreated = true
      }

      let campaignMembershipCreated = false
      if (campaignId) {
        const existingCampaign = await client.query(
          `SELECT 1 FROM campaign_memberships WHERE campaign_id = $1 AND account_id = $2 AND status = 'active'`,
          [campaignId, input.accountId]
        )
        if ((existingCampaign.rowCount ?? 0) === 0) {
          await client.query(
            `INSERT INTO campaign_memberships (id, campaign_id, world_id, account_id, status, joined_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, 'active', $5, $5, $5)`,
            [randomUUID(), campaignId, worldId, input.accountId, nowIso]
          )
          campaignMembershipCreated = true
        }
      }

      await client.query(
        `INSERT INTO world_invite_link_acceptances
           (id, link_id, world_id, account_id, acceptance_key, world_membership_created, campaign_membership_created, accepted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [randomUUID(), link.id, worldId, input.accountId, acceptanceKey, worldMembershipCreated, campaignMembershipCreated, nowIso]
      )
      await client.query('UPDATE world_invite_links SET accepted_count = accepted_count + 1, updated_at = $2 WHERE id = $1', [link.id, nowIso])

      const live = await readLiveState()
      await client.query('COMMIT')
      return {
        ok: true, alreadyAccepted: false, linkId: String(link.id), worldId: String(worldId), campaignId, partyId,
        ...live, worldMembershipCreated, campaignMembershipCreated
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  })
}

// --- Registration allowance ---------------------------------------------------
// Invite-gated Account creation must not be unbounded: a link may provision at
// most max(2 x max_uses, 3) Accounts. The slot is claimed in ONE conditional
// UPDATE (durable, exact across instances and restarts) BEFORE the Directus
// user is created, and is never refunded -- so a retry, a typo, or an email
// that already has an Account all cost the same, and the allowance cannot be
// used to tell them apart. Claiming a slot never touches accepted_count.
export const INVITE_LINK_REGISTRATION_ALLOWANCE_FACTOR = 2
export const INVITE_LINK_REGISTRATION_ALLOWANCE_MIN = 3

export type ClaimRegistrationResult =
  | { ok: true }
  | { ok: false; reason: 'not-found' | 'revoked' | 'expired' | 'exhausted' | 'allowance-used' }
  | InvitationsPersistenceFailure

export async function claimInviteLinkRegistrationAtomic(input: { tokenHash: string; now?: Date }): Promise<ClaimRegistrationResult> {
  return await withInvitationsPersistenceFailureHandling(async (): Promise<ClaimRegistrationResult> => {
    const now = (input.now ?? new Date()).toISOString()
    const pool = getInvitationsPool()
    const claimed = await pool.query(
      `UPDATE world_invite_links
       SET registrations_used = registrations_used + 1, updated_at = $2
       WHERE token_hash = $1 AND status = 'active' AND expires_at > $2
         AND accepted_count < max_uses
         AND registrations_used < GREATEST(max_uses * $3, $4)
       RETURNING id`,
      [input.tokenHash, now, INVITE_LINK_REGISTRATION_ALLOWANCE_FACTOR, INVITE_LINK_REGISTRATION_ALLOWANCE_MIN]
    )
    if ((claimed.rowCount ?? 0) > 0) return { ok: true }

    const row = (await pool.query(
      'SELECT status, expires_at, max_uses, accepted_count FROM world_invite_links WHERE token_hash = $1',
      [input.tokenHash]
    )).rows[0]
    if (!row) return { ok: false, reason: 'not-found' }
    if (row.status !== 'active') return { ok: false, reason: 'revoked' }
    if (new Date(row.expires_at).getTime() <= new Date(now).getTime()) return { ok: false, reason: 'expired' }
    if (Number(row.accepted_count) >= Number(row.max_uses)) return { ok: false, reason: 'exhausted' }
    return { ok: false, reason: 'allowance-used' }
  })
}
