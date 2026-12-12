// Unit tests for outbound mail (server/utils/mailer.ts). Player Onboarding
// Pass 2 (Email Invite Flow). nodemailer's own SMTP transport is mocked at
// the boundary -- what is under test is isMailerConfigured()'s all-five-
// required gate and sendInvitationEmail's error typing (never swallowed),
// not a real SMTP handshake (that is what the disposable maildev
// container in the integration suite is for).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createTransportMock, sendMailMock } = vi.hoisted(() => ({
  createTransportMock: vi.fn(),
  sendMailMock: vi.fn()
}))

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock
  }
}))

;(globalThis as any).useRuntimeConfig = () => ({ public: {} })

import { isMailerConfigured, MailerNotConfiguredError, MailerSendError, resetMailerTransportForTesting, sendInvitationEmail } from '../../../server/utils/mailer'

const REQUIRED_ENV = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'user',
  SMTP_PASS: 'pass',
  SMTP_FROM_ADDRESS: 'invites@example.test'
}

function clearSmtpEnv() {
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM_ADDRESS', 'SMTP_FROM_NAME']) {
    delete process.env[key]
  }
}

beforeEach(() => {
  clearSmtpEnv()
  createTransportMock.mockReset()
  sendMailMock.mockReset()
  createTransportMock.mockReturnValue({ sendMail: sendMailMock })
  resetMailerTransportForTesting()
})

describe('isMailerConfigured', () => {
  it('is false when nothing is set', () => {
    expect(isMailerConfigured()).toBe(false)
  })

  it('is false when any one of the five required values is missing', () => {
    Object.assign(process.env, REQUIRED_ENV)
    delete process.env.SMTP_FROM_ADDRESS
    expect(isMailerConfigured()).toBe(false)
  })

  it('is true once all five are set', () => {
    Object.assign(process.env, REQUIRED_ENV)
    expect(isMailerConfigured()).toBe(true)
  })
})

describe('sendInvitationEmail', () => {
  it('throws MailerNotConfiguredError without ever constructing a transport', async () => {
    await expect(sendInvitationEmail({ to: 'player@example.test', worldName: 'World', acceptUrl: 'https://example.test/invitations/abc' }))
      .rejects.toBeInstanceOf(MailerNotConfiguredError)
    expect(createTransportMock).not.toHaveBeenCalled()
  })

  it('sends with the configured from-address and the given recipient/subject/link', async () => {
    Object.assign(process.env, REQUIRED_ENV)
    sendMailMock.mockResolvedValueOnce({ messageId: 'abc' })

    await sendInvitationEmail({ to: 'player@example.test', worldName: 'The Shattered Coast', acceptUrl: 'https://example.test/invitations/abc' })

    expect(sendMailMock).toHaveBeenCalledTimes(1)
    const sent = sendMailMock.mock.calls[0][0]
    expect(sent.to).toBe('player@example.test')
    expect(sent.from).toContain('invites@example.test')
    expect(sent.html).toContain('https://example.test/invitations/abc')
    expect(sent.text).toContain('https://example.test/invitations/abc')
  })

  it('wraps a transport send failure in MailerSendError -- never swallowed', async () => {
    Object.assign(process.env, REQUIRED_ENV)
    sendMailMock.mockRejectedValueOnce(new Error('connection refused'))

    await expect(sendInvitationEmail({ to: 'player@example.test', worldName: 'World', acceptUrl: 'https://example.test/invitations/abc' }))
      .rejects.toBeInstanceOf(MailerSendError)
  })

  it('uses secure:true only for port 465', async () => {
    Object.assign(process.env, REQUIRED_ENV, { SMTP_PORT: '465' })
    sendMailMock.mockResolvedValueOnce({ messageId: 'abc' })

    await sendInvitationEmail({ to: 'player@example.test', worldName: 'World', acceptUrl: 'https://example.test/invitations/abc' })

    expect(createTransportMock).toHaveBeenCalledWith(expect.objectContaining({ port: 465, secure: true }))
  })
})
