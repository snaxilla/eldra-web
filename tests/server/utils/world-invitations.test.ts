// Unit tests for World Invitations orchestration
// (server/utils/world-invitations.ts). Player Onboarding Pass 2 (Email
// Invite Flow). Every conditional-transition call (the atomic module) and
// every Directus/mailer boundary is mocked, following this repo's own
// established pattern (see tests/server/utils/world-memberships.test.ts) --
// what is under test here is email normalization, lazy-expiry
// classification, create/resend/revoke validation, and the mailer-failure
// contract, not Directus's or Postgres's own behavior. The full
// provisioning sequence (redeemInvitation) is covered end to end against
// disposable Directus + Postgres in
// tests/integration/world-invitations-accept.integration.test.ts instead --
// mocking eight collaborators here to re-derive that sequence would test
// the mocks, not the real failure modes the approved plan cares about.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { directusServiceRequestMock, resendInvitationAtomicMock, revokeInvitationAtomicMock, getWorldByIdMock, sendInvitationEmailMock } = vi.hoisted(() => ({
  directusServiceRequestMock: vi.fn(),
  resendInvitationAtomicMock: vi.fn(),
  revokeInvitationAtomicMock: vi.fn(),
  getWorldByIdMock: vi.fn(),
  sendInvitationEmailMock: vi.fn()
}))

vi.mock('../../../server/utils/directus', () => ({
  directusServiceRequest: directusServiceRequestMock
}))

vi.mock('../../../server/utils/world-invitation-atomic', () => ({
  resendInvitationAtomic: resendInvitationAtomicMock,
  revokeInvitationAtomic: revokeInvitationAtomicMock,
  // Unused by the functions under test in this file, but the module
  // under test imports them too -- a real import of the un-mocked module
  // would reach for `pg`'s Pool, which is exactly what this unit suite
  // (as opposed to the integration suite) exists to avoid.
  claimInvitationAtomic: vi.fn(),
  acquireProvisioningLeaseAtomic: vi.fn(),
  flagStaleProvisioningAtomic: vi.fn(),
  recordAcceptingAccountAtomic: vi.fn(),
  markInvitationNeedsReviewAtomic: vi.fn(),
  // Player Onboarding Pass 3: redeemInvitation now calls this in place of
  // the old separate finalizeInvitationAcceptedAtomic + addMember/
  // membershipExists sequence -- see world-invitation-atomic.ts's own
  // header. Still unused by the functions under test in this file (same
  // reasoning as the other entries above).
  grantMembershipAndFinalizeInvitationAtomic: vi.fn()
}))

vi.mock('../../../server/utils/worlds', () => ({
  getWorldById: getWorldByIdMock
}))

vi.mock('../../../server/utils/mailer', () => ({
  sendInvitationEmail: sendInvitationEmailMock
}))

vi.mock('../../../server/utils/eldra-accounts', () => ({
  resolveAccountForIdentity: vi.fn()
}))

// Bare Nitro auto-import global -- see world-invitations.ts's own
// buildAcceptUrl, mirroring server/utils/directus.ts's convention
// (confirmed by tests/integration/media-folders-delete-atomic.integration.test.ts's
// identical shim).
;(globalThis as any).useRuntimeConfig = () => ({ public: { appBaseUrl: 'https://eldra.example' } })

import {
  createInvitation,
  getInvitationPreview,
  normalizeInvitationEmail,
  resendInvitation,
  revokeInvitation
} from '../../../server/utils/world-invitations'

function jsonResponse(data: unknown) {
  return { data }
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
  resendInvitationAtomicMock.mockReset()
  revokeInvitationAtomicMock.mockReset()
  getWorldByIdMock.mockReset()
  sendInvitationEmailMock.mockReset()
  getWorldByIdMock.mockResolvedValue({ id: '7', name: 'The Shattered Coast' })
  sendInvitationEmailMock.mockResolvedValue(undefined)
})

describe('normalizeInvitationEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeInvitationEmail('  Player@Example.COM  ')).toBe('player@example.com')
  })
})

describe('createInvitation', () => {
  it('rejects a malformed email before any store call', async () => {
    await expect(createInvitation(7, 'not-an-email', 'gm-1')).rejects.toMatchObject({ statusCode: 400 })
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('rejects when an active invitation already exists for this world+email', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([
      { id: 'inv-1', world_id: 7, email: 'player@example.com', role: 'player', status: 'issued', invited_by_account_id: 'gm-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }
    ]))

    await expect(createInvitation(7, 'player@example.com', 'gm-1')).rejects.toMatchObject({ statusCode: 409 })
  })

  it('creates the row, sends the email with the expected accept URL, and returns the rawToken', async () => {
    directusServiceRequestMock.mockImplementation(async (_path: string, options: any) => {
      if (options.method === 'GET') return jsonResponse([]) // no existing active invite
      return jsonResponse({ id: 'inv-1', ...options.body })
    })

    const { invitation, rawToken } = await createInvitation(7, 'Player@Example.com', 'gm-1')

    expect(invitation.email).toBe('player@example.com')
    expect(invitation.status).toBe('issued')
    expect(rawToken).toBeTruthy()

    expect(sendInvitationEmailMock).toHaveBeenCalledTimes(1)
    const sendArgs = sendInvitationEmailMock.mock.calls[0][0]
    expect(sendArgs.to).toBe('player@example.com')
    expect(sendArgs.worldName).toBe('The Shattered Coast')
    expect(sendArgs.acceptUrl).toBe(`https://eldra.example/invitations/${rawToken}`)

    const postCall = directusServiceRequestMock.mock.calls.find(([, options]) => options.method === 'POST')
    expect(postCall?.[1].body).toMatchObject({ world_id: 7, email: 'player@example.com', role: 'player', status: 'issued' })
  })

  it('still persists the row when the email send fails, and surfaces a retryable 502', async () => {
    directusServiceRequestMock.mockImplementation(async (_path: string, options: any) => {
      if (options.method === 'GET') return jsonResponse([])
      return jsonResponse({ id: 'inv-1', ...options.body })
    })
    sendInvitationEmailMock.mockRejectedValueOnce(new Error('SMTP connection refused'))

    await expect(createInvitation(7, 'player@example.com', 'gm-1')).rejects.toMatchObject({ statusCode: 502 })

    // The row was created BEFORE the send was attempted -- a send failure
    // never rolls it back. Resend (not resubmitting create) is the retry
    // path; see this test's sibling in resendInvitation's own describe
    // block.
    const postCall = directusServiceRequestMock.mock.calls.find(([, options]) => options.method === 'POST')
    expect(postCall).toBeTruthy()
  })
})

describe('resendInvitation', () => {
  it('404s when the invitation does not exist', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([]))
    await expect(resendInvitation('missing-id', 7)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('surfaces a 409 when the atomic transition reports the invite is not resendable (e.g. claimed)', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([
      { id: 'inv-1', world_id: 7, email: 'player@example.com', role: 'player', status: 'claimed', invited_by_account_id: 'gm-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }
    ]))
    resendInvitationAtomicMock.mockResolvedValueOnce({ ok: false, reason: 'not-resendable', message: 'This invite is currently being accepted and cannot be resent.' })

    await expect(resendInvitation('inv-1', 7)).rejects.toMatchObject({ statusCode: 409 })
  })

  it('rotates the token and re-sends on success', async () => {
    const existingRow = { id: 'inv-1', world_id: 7, email: 'player@example.com', role: 'player', status: 'issued', invited_by_account_id: 'gm-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }
    directusServiceRequestMock.mockImplementation(async () => jsonResponse([existingRow]))
    resendInvitationAtomicMock.mockResolvedValueOnce({ ok: true })

    const { rawToken } = await resendInvitation('inv-1', 7)

    expect(rawToken).toBeTruthy()
    expect(resendInvitationAtomicMock).toHaveBeenCalledTimes(1)
    expect(sendInvitationEmailMock).toHaveBeenCalledTimes(1)
  })
})

describe('revokeInvitation', () => {
  it('404s when the invitation does not exist', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([]))
    await expect(revokeInvitation('missing-id', 7)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('surfaces a 409 when the atomic transition reports the invite is not revocable (e.g. claimed)', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([
      { id: 'inv-1', world_id: 7, email: 'player@example.com', role: 'player', status: 'claimed', invited_by_account_id: 'gm-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }
    ]))
    revokeInvitationAtomicMock.mockResolvedValueOnce({ ok: false, reason: 'not-revocable', message: 'not revocable' })

    await expect(revokeInvitation('inv-1', 7)).rejects.toMatchObject({ statusCode: 409 })
  })

  it('revokes an issued invitation', async () => {
    const issuedRow = { id: 'inv-1', world_id: 7, email: 'player@example.com', role: 'player', status: 'issued', invited_by_account_id: 'gm-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }
    const revokedRow = { ...issuedRow, status: 'revoked', revoked_at: '2026-01-02T00:00:00Z' }
    let callCount = 0
    directusServiceRequestMock.mockImplementation(async () => {
      callCount += 1
      return jsonResponse(callCount === 1 ? [issuedRow] : [revokedRow])
    })
    revokeInvitationAtomicMock.mockResolvedValueOnce({ ok: true })

    const invitation = await revokeInvitation('inv-1', 7)
    expect(invitation.status).toBe('revoked')
  })
})

describe('getInvitationPreview', () => {
  function row(overrides: Record<string, unknown> = {}) {
    return {
      id: 'inv-1',
      world_id: 7,
      email: 'player@example.com',
      role: 'player',
      status: 'issued',
      invited_by_account_id: 'gm-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      expires_at: '2099-01-01T00:00:00Z',
      ...overrides
    }
  }

  it('reports not-found for an unknown token', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([]))
    expect(await getInvitationPreview('unknown-token')).toEqual({ valid: false, reason: 'not-found' })
  })

  it('classifies an issued-but-expired row as expired, lazily -- never writing the row', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([row({ status: 'issued', expires_at: '2000-01-01T00:00:00Z' })]))
    expect(await getInvitationPreview('token')).toEqual({ valid: false, reason: 'expired' })
    // A read-only GET only -- no PATCH/POST was made to persist 'expired'.
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(1)
    expect(directusServiceRequestMock.mock.calls[0][1].method).toBe('GET')
  })

  it('reports already-accepted distinctly from revoked/needs-review', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([row({ status: 'accepted' })]))
    expect(await getInvitationPreview('token')).toEqual({ valid: false, reason: 'already-accepted' })
  })

  it('reports revoked', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([row({ status: 'revoked' })]))
    expect(await getInvitationPreview('token')).toEqual({ valid: false, reason: 'revoked' })
  })

  it('reports needs-review', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([row({ status: 'needs_review' })]))
    expect(await getInvitationPreview('token')).toEqual({ valid: false, reason: 'needs-review' })
  })

  it('reports valid:true for an unexpired issued row, including the world name', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([row()]))
    expect(await getInvitationPreview('token')).toEqual({ valid: true, worldName: 'The Shattered Coast', email: 'player@example.com', role: 'player' })
  })

  it('reports valid:true for a claimed row -- a legitimate in-flight/retryable accept attempt', async () => {
    directusServiceRequestMock.mockResolvedValueOnce(jsonResponse([row({ status: 'claimed' })]))
    const preview = await getInvitationPreview('token')
    expect(preview.valid).toBe(true)
  })
})
