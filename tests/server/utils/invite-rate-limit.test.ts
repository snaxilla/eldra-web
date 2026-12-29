import { beforeEach, describe, expect, it } from 'vitest'
import {
  INVITE_REGISTRATION_MAX_PER_CLIENT,
  INVITE_REGISTRATION_WINDOW_MS,
  resetInviteRegistrationLimiterForTesting,
  takeInviteRegistrationAttempt
} from '../../../server/utils/invite-rate-limit'

beforeEach(() => resetInviteRegistrationLimiterForTesting())

describe('invite registration limiter', () => {
  it('allows the limit, then refuses with a retry delay, per client', () => {
    for (let i = 0; i < INVITE_REGISTRATION_MAX_PER_CLIENT; i++) expect(takeInviteRegistrationAttempt('1.1.1.1', 1000)).toEqual({ allowed: true })
    const refused = takeInviteRegistrationAttempt('1.1.1.1', 2000)
    expect(refused).toMatchObject({ allowed: false })
    expect((refused as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0)
    expect(takeInviteRegistrationAttempt('2.2.2.2', 2000)).toEqual({ allowed: true })
  })

  it('opens a fresh window after it elapses', () => {
    for (let i = 0; i < INVITE_REGISTRATION_MAX_PER_CLIENT + 1; i++) takeInviteRegistrationAttempt('1.1.1.1', 1000)
    expect(takeInviteRegistrationAttempt('1.1.1.1', 1000 + INVITE_REGISTRATION_WINDOW_MS + 1)).toEqual({ allowed: true })
  })
})
