// Real PostgreSQL integration tests -- World invite links (link / QR
// joining), acceptInviteLinkAtomic. DISPOSABLE Postgres only.
//
// Required env:
//   ELDRA_INVITATIONS_DB_URL            the least-privilege eldra_invitations_writer role
//                                       (scripts/directus/create-invitations-writer-role.mjs,
//                                       run with --confirm against the test database FIRST --
//                                       that run is what proves its grant set is sufficient).
//   ELDRA_INVITATIONS_TEST_ADMIN_DB_URL a superuser for setup/seeding/assertions only.
//
// The tables below are the minimal shapes the atomic module touches (the real
// ones are Directus-managed: create-world-invite-links-schema.mjs,
// create-campaigns-schema.mjs, create-world-memberships-schema.mjs). Created
// IF NOT EXISTS so a re-run against the same database is harmless.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import { acceptInviteLinkAtomic, claimInviteLinkRegistrationAtomic } from '../../server/utils/world-invite-link-atomic'
import { __closePoolForTesting } from '../../server/utils/world-invitation-atomic'

const DATABASE_URL = process.env.ELDRA_INVITATIONS_DB_URL
const ADMIN_DATABASE_URL = process.env.ELDRA_INVITATIONS_TEST_ADMIN_DB_URL
if (!DATABASE_URL || !ADMIN_DATABASE_URL) {
  throw new Error('ELDRA_INVITATIONS_DB_URL and ELDRA_INVITATIONS_TEST_ADMIN_DB_URL must point at a disposable PostgreSQL instance.')
}

const DDL = [
  `CREATE TABLE IF NOT EXISTS world_invitations (id uuid PRIMARY KEY, world_id integer, email varchar, role varchar, status varchar, token_hash varchar UNIQUE, invited_by_account_id uuid, accepting_account_id uuid, processing_attempt_id varchar, processing_started_at timestamptz, review_reason varchar, created_at timestamptz, updated_at timestamptz, expires_at timestamptz, claimed_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)`,
  `CREATE TABLE IF NOT EXISTS world_memberships (id uuid PRIMARY KEY, world_id integer, account_id uuid, role varchar, created_at timestamptz, updated_at timestamptz)`,
  `CREATE TABLE IF NOT EXISTS eldra_accounts (id uuid PRIMARY KEY, status varchar)`,
  `CREATE TABLE IF NOT EXISTS campaigns (id uuid PRIMARY KEY, world_id integer, status varchar)`,
  `CREATE TABLE IF NOT EXISTS parties (id uuid PRIMARY KEY, campaign_id uuid, world_id integer, status varchar)`,
  `CREATE TABLE IF NOT EXISTS campaign_memberships (id uuid PRIMARY KEY, campaign_id uuid, world_id integer, account_id uuid, status varchar, joined_at timestamptz, removed_at timestamptz, created_at timestamptz, updated_at timestamptz)`,
  `CREATE TABLE IF NOT EXISTS world_invite_links (id uuid PRIMARY KEY, world_id integer, campaign_id uuid, party_id uuid, token_hash varchar UNIQUE, status varchar, max_uses integer, accepted_count integer DEFAULT 0, registrations_used integer DEFAULT 0, created_by_account_id uuid, created_at timestamptz, updated_at timestamptz, expires_at timestamptz, revoked_at timestamptz)`,
  `CREATE TABLE IF NOT EXISTS world_invite_link_acceptances (id uuid PRIMARY KEY, link_id uuid, world_id integer, account_id uuid, acceptance_key varchar UNIQUE, world_membership_created boolean, campaign_membership_created boolean, accepted_at timestamptz)`
]

let admin: Client

const WORLD = 7
const OTHER_WORLD = 8

async function account(status = 'active'): Promise<string> {
  const id = randomUUID()
  await admin.query('INSERT INTO eldra_accounts (id, status) VALUES ($1, $2)', [id, status])
  return id
}

async function member(worldId: number, accountId: string, role: string) {
  await admin.query('INSERT INTO world_memberships (id, world_id, account_id, role) VALUES ($1,$2,$3,$4)', [randomUUID(), worldId, accountId, role])
}

async function campaign(worldId: number, status = 'active'): Promise<string> {
  const id = randomUUID()
  await admin.query('INSERT INTO campaigns (id, world_id, status) VALUES ($1,$2,$3)', [id, worldId, status])
  return id
}

async function party(campaignId: string, worldId: number, status = 'active'): Promise<string> {
  const id = randomUUID()
  await admin.query('INSERT INTO parties (id, campaign_id, world_id, status) VALUES ($1,$2,$3,$4)', [id, campaignId, worldId, status])
  return id
}

type LinkOpts = { campaignId?: string | null; partyId?: string | null; maxUses?: number; status?: string; expiresAt?: Date; worldId?: number }

// Creates a link whose issuer is a real GM member of its World.
async function link(opts: LinkOpts = {}) {
  const issuer = await account()
  const worldId = opts.worldId ?? WORLD
  await member(worldId, issuer, 'gm')
  const id = randomUUID()
  const tokenHash = `hash-${id}`
  await admin.query(
    `INSERT INTO world_invite_links (id, world_id, campaign_id, party_id, token_hash, status, max_uses, accepted_count, created_by_account_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9)`,
    [id, worldId, opts.campaignId ?? null, opts.partyId ?? null, tokenHash, opts.status ?? 'active', opts.maxUses ?? 8, issuer, opts.expiresAt ?? new Date(Date.now() + 86_400_000)]
  )
  return { id, tokenHash, issuer }
}

const accept = (l: { tokenHash: string; issuer: string }, accountId: string) =>
  acceptInviteLinkAtomic({ tokenHash: l.tokenHash, accountId, verifiedIssuerAccountId: l.issuer })

async function count(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await admin.query(sql, params)).rows[0].n)
}

beforeAll(async () => {
  admin = new Client({ connectionString: ADMIN_DATABASE_URL })
  await admin.connect()
  for (const statement of DDL) await admin.query(statement)
})

afterAll(async () => {
  await admin.end()
  await __closePoolForTesting()
})

beforeEach(async () => {
  await admin.query('TRUNCATE world_memberships, eldra_accounts, campaigns, parties, campaign_memberships, world_invite_links, world_invite_link_acceptances')
})

describe('acceptInviteLinkAtomic -- grants', () => {
  it('World-only link: adds a Player membership, one acceptance, count 1', async () => {
    const l = await link()
    const a = await account()
    const r = await accept(l, a)
    expect(r).toMatchObject({ ok: true, alreadyAccepted: false, worldRole: 'player', worldMembershipCreated: true, campaignMember: false })
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1 AND role=$2', [a, 'player'])).toBe(1)
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(1)
    expect(await count('SELECT count(*) n FROM world_invite_link_acceptances WHERE link_id=$1', [l.id])).toBe(1)
  })

  it('Campaign + Party link: World AND Campaign membership are granted together', async () => {
    const c = await campaign(WORLD)
    const p = await party(c, WORLD)
    const l = await link({ campaignId: c, partyId: p })
    const a = await account()
    const r = await accept(l, a)
    expect(r).toMatchObject({ ok: true, campaignMember: true, campaignMembershipCreated: true, campaignId: c, partyId: p })
    expect(await count(`SELECT count(*) n FROM campaign_memberships WHERE campaign_id=$1 AND account_id=$2 AND status='active'`, [c, a])).toBe(1)
  })

  it('never downgrades or upgrades: an existing GM/Owner keeps their role and gets no second membership row', async () => {
    for (const role of ['gm', 'owner', 'observer']) {
      const l = await link()
      const a = await account()
      await member(WORLD, a, role)
      const r = await accept(l, a)
      expect(r).toMatchObject({ ok: true, worldRole: role, worldMembershipCreated: false })
      expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(1)
      expect((await admin.query('SELECT role FROM world_memberships WHERE account_id=$1', [a])).rows[0].role).toBe(role)
    }
  })

  it('an existing active Campaign membership is not duplicated', async () => {
    const c = await campaign(WORLD)
    const l = await link({ campaignId: c })
    const a = await account()
    await member(WORLD, a, 'player')
    await admin.query(`INSERT INTO campaign_memberships (id, campaign_id, world_id, account_id, status) VALUES ($1,$2,$3,$4,'active')`, [randomUUID(), c, WORLD, a])
    const r = await accept(l, a)
    expect(r).toMatchObject({ ok: true, campaignMembershipCreated: false, campaignMember: true })
    expect(await count('SELECT count(*) n FROM campaign_memberships WHERE account_id=$1', [a])).toBe(1)
  })
})

describe('acceptInviteLinkAtomic -- use limit and retries under real concurrency', () => {
  it('10 distinct Accounts race for 3 uses: exactly 3 succeed, 7 are exhausted, count = 3, no extra rows', async () => {
    const l = await link({ maxUses: 3 })
    const accounts = await Promise.all(Array.from({ length: 10 }, () => account()))
    const results = await Promise.all(accounts.map(a => accept(l, a)))
    expect(results.filter(r => r.ok).length).toBe(3)
    expect(results.filter(r => !r.ok && r.reason === 'exhausted').length).toBe(7)
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(3)
    expect(await count('SELECT count(*) n FROM world_invite_link_acceptances WHERE link_id=$1', [l.id])).toBe(3)
    expect(await count(`SELECT count(*) n FROM world_memberships WHERE role='player'`)).toBe(3)
  })

  it('one Account retrying 6x in parallel consumes exactly ONE use and one membership', async () => {
    const l = await link({ maxUses: 5 })
    const a = await account()
    const results = await Promise.all(Array.from({ length: 6 }, () => accept(l, a)))
    expect(results.every(r => r.ok)).toBe(true)
    expect(results.filter(r => r.ok && !r.alreadyAccepted).length).toBe(1)
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(1)
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(1)
  })

  it('one Account accepting does NOT close a group link for the next Account', async () => {
    const l = await link({ maxUses: 2 })
    expect((await accept(l, await account())).ok).toBe(true)
    expect((await accept(l, await account())).ok).toBe(true)
    expect(await accept(l, await account())).toMatchObject({ ok: false, reason: 'exhausted' })
  })
})

describe('acceptInviteLinkAtomic -- availability', () => {
  it('revoked / expired links refuse new Accounts and write nothing', async () => {
    const revoked = await link({ status: 'revoked' })
    const expired = await link({ expiresAt: new Date(Date.now() - 1000) })
    const a = await account()
    expect(await accept(revoked, a)).toMatchObject({ ok: false, reason: 'revoked' })
    expect(await accept(expired, a)).toMatchObject({ ok: false, reason: 'expired' })
    expect(await accept({ tokenHash: 'nope', issuer: a }, a)).toMatchObject({ ok: false, reason: 'not-found' })
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(0)
  })

  it('an Account that already accepted can resume after revoke, expiry or exhaustion -- read-only', async () => {
    const l = await link({ maxUses: 1 })
    const a = await account()
    await accept(l, a)
    await admin.query(`UPDATE world_invite_links SET status='revoked', expires_at = now() - interval '1 day' WHERE id=$1`, [l.id])
    const r = await accept(l, a)
    expect(r).toMatchObject({ ok: true, alreadyAccepted: true, worldRole: 'player', worldMembershipCreated: false })
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(1)
  })

  it('removed-member behaviour: after a manager removes the member, resume reports NO access and restores NOTHING', async () => {
    const c = await campaign(WORLD)
    const l = await link({ campaignId: c })
    const a = await account()
    await accept(l, a)
    await admin.query('DELETE FROM world_memberships WHERE account_id=$1', [a])
    await admin.query(`UPDATE campaign_memberships SET status='removed' WHERE account_id=$1`, [a])
    const r = await accept(l, a)
    expect(r).toMatchObject({ ok: true, alreadyAccepted: true, worldRole: null, campaignMember: false })
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(0)
    expect(await count(`SELECT count(*) n FROM campaign_memberships WHERE account_id=$1 AND status='active'`, [a])).toBe(0)
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(1)
  })
})

describe('acceptInviteLinkAtomic -- destination and authority', () => {
  it('cross-World destination (Campaign in another World) is refused, and NOTHING is written (no partial access)', async () => {
    const foreign = await campaign(OTHER_WORLD)
    const l = await link({ campaignId: foreign })
    const a = await account()
    expect(await accept(l, a)).toMatchObject({ ok: false, reason: 'destination-unavailable' })
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(0)
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(0)
  })

  it('Party from another Campaign, archived Campaign, archived Party, Party without Campaign: all refused', async () => {
    const c1 = await campaign(WORLD)
    const c2 = await campaign(WORLD)
    const strayParty = await party(c2, WORLD)
    const archivedCampaign = await campaign(WORLD, 'archived')
    const archivedParty = await party(c1, WORLD, 'archived')
    const a = await account()
    for (const opts of [
      { campaignId: c1, partyId: strayParty },
      { campaignId: archivedCampaign },
      { campaignId: c1, partyId: archivedParty },
      { partyId: strayParty }
    ]) {
      expect(await accept(await link(opts), a)).toMatchObject({ ok: false, reason: 'destination-unavailable' })
    }
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(0)
  })

  it('an issuer who left the World can no longer admit anyone; a mismatched verified issuer is refused', async () => {
    const l = await link()
    const a = await account()
    expect(await acceptInviteLinkAtomic({ tokenHash: l.tokenHash, accountId: a, verifiedIssuerAccountId: await account() }))
      .toMatchObject({ ok: false, reason: 'issuer-unavailable' })
    await admin.query('DELETE FROM world_memberships WHERE account_id=$1', [l.issuer])
    expect(await accept(l, a)).toMatchObject({ ok: false, reason: 'issuer-unavailable' })
    expect(await count('SELECT count(*) n FROM world_memberships WHERE account_id=$1', [a])).toBe(0)
  })

  it('an inactive Account cannot join', async () => {
    const l = await link()
    const a = await account('suspended')
    expect(await accept(l, a)).toMatchObject({ ok: false, reason: 'account-inactive' })
  })
})

describe('writer role grant set (least privilege)', () => {
  it('the role can add a Campaign membership but can NOT update or delete one, nor delete a World membership', async () => {
    const pool = new Pool({ connectionString: DATABASE_URL })
    try {
      await expect(pool.query(`UPDATE campaign_memberships SET status='removed'`)).rejects.toThrow(/permission denied/)
      await expect(pool.query('DELETE FROM campaign_memberships')).rejects.toThrow(/permission denied/)
      await expect(pool.query('DELETE FROM world_memberships')).rejects.toThrow(/permission denied/)
      await expect(pool.query('UPDATE world_memberships SET role=$1', ['owner'])).rejects.toThrow(/permission denied/)
      await expect(pool.query('INSERT INTO campaigns (id) VALUES ($1)', [randomUUID()])).rejects.toThrow(/permission denied/)
    } finally {
      await pool.end()
    }
  })
})

describe('claimInviteLinkRegistrationAtomic -- bounded provisioning, separate from joining', () => {
  const claim = (l: { tokenHash: string }) => claimInviteLinkRegistrationAtomic({ tokenHash: l.tokenHash })

  it('20 concurrent claims on a 2-use link admit exactly max(2x2, 3) = 4; the rest are allowance-used; accepted_count never moves', async () => {
    const l = await link({ maxUses: 2 })
    const results = await Promise.all(Array.from({ length: 20 }, () => claim(l)))
    expect(results.filter(r => r.ok).length).toBe(4)
    expect(results.filter(r => !r.ok && r.reason === 'allowance-used').length).toBe(16)
    expect(await count('SELECT registrations_used n FROM world_invite_links WHERE id=$1', [l.id])).toBe(4)
    expect(await count('SELECT accepted_count n FROM world_invite_links WHERE id=$1', [l.id])).toBe(0)
  })

  it('a single-use link still allows the floor of 3 provisioned Accounts', async () => {
    const l = await link({ maxUses: 1 })
    const results = await Promise.all(Array.from({ length: 6 }, () => claim(l)))
    expect(results.filter(r => r.ok).length).toBe(3)
  })

  it('registering never consumes a join: after the allowance is spent, joining still works until max_uses', async () => {
    const l = await link({ maxUses: 2 })
    for (let i = 0; i < 4; i++) await claim(l)
    expect(await claim(l)).toMatchObject({ ok: false, reason: 'allowance-used' })
    expect((await accept(l, await account())).ok).toBe(true)
    expect((await accept(l, await account())).ok).toBe(true)
  })

  it('refuses revoked, expired, exhausted (all joins used) and unknown links without counting', async () => {
    const revoked = await link({ status: 'revoked' })
    const expired = await link({ expiresAt: new Date(Date.now() - 1000) })
    const full = await link({ maxUses: 1 })
    await accept(full, await account())
    expect(await claim(revoked)).toMatchObject({ ok: false, reason: 'revoked' })
    expect(await claim(expired)).toMatchObject({ ok: false, reason: 'expired' })
    expect(await claim(full)).toMatchObject({ ok: false, reason: 'exhausted' })
    expect(await claim({ tokenHash: 'nope' })).toMatchObject({ ok: false, reason: 'not-found' })
    expect(await count('SELECT sum(registrations_used)::int n FROM world_invite_links')).toBe(0)
  })
})
