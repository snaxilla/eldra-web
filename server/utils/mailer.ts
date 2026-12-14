// Outbound mail -- Player Onboarding Pass 2 (Email Invite Flow). The
// FIRST and only outbound-mail code in this codebase (confirmed via a
// full repo + package.json grep before this pass began -- no prior
// mail/SMTP dependency existed at all).
//
// PROVIDER-NEUTRAL BY CONSTRUCTION, SAME POSTURE AS oidc.ts. Nothing here
// names Resend, or any other provider -- the only input is whatever an
// operator puts in SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/
// SMTP_FROM_ADDRESS/SMTP_FROM_NAME. Sam has independently verified
// Resend's own SMTP endpoint (smtp.resend.com:465, TLS, sender
// invites@notify.theledouxs.com) delivers to a real inbox outside this
// codebase; this module is pointed at it only via those env vars, never
// hardcoded.
//
// `nodemailer` is the standard, maintained, provider-neutral Node SMTP
// client -- the one new dependency this pass introduces.
//
// DEV/TEST TARGET: a local mail catcher (maildev), reached by pointing
// SMTP_HOST/SMTP_PORT at it -- no code branch here treats dev/test
// specially; it is the exact same client pointed at a different host.
import nodemailer from 'nodemailer'

// nodemailer's own types export `createTransport`'s return value as
// `Mail<T, D>` with no standalone `Transporter` type alias -- derived
// here rather than naming a type the package does not export.
type Transporter = ReturnType<typeof nodemailer.createTransport>

function readSmtpEnv() {
  // `useRuntimeConfig`/`createError` used as bare Nitro auto-import
  // globals, matching server/utils/directus.ts's own
  // getRuntimeDirectusConfig exactly -- process.env is checked first (the
  // same precedence directus.ts uses), runtimeConfig second, so this
  // module behaves identically whether called inside a real Nuxt/Nitro
  // request or under plain Vitest with the same globalThis shim
  // tests/integration/media-folders-delete-atomic.integration.test.ts
  // already establishes.
  const config: any = useRuntimeConfig()

  return {
    host: String(process.env.SMTP_HOST || config.smtpHost || ''),
    port: Number(process.env.SMTP_PORT || config.smtpPort || 0),
    user: String(process.env.SMTP_USER || config.smtpUser || ''),
    pass: String(process.env.SMTP_PASS || config.smtpPass || ''),
    fromAddress: String(process.env.SMTP_FROM_ADDRESS || config.smtpFromAddress || ''),
    fromName: String(process.env.SMTP_FROM_NAME || config.smtpFromName || 'Eldra')
  }
}

export function isMailerConfigured(): boolean {
  const env = readSmtpEnv()
  return Boolean(env.host && env.port && env.user && env.pass && env.fromAddress)
}

export class MailerNotConfiguredError extends Error {
  constructor() {
    super('Outbound mail is not configured')
    this.name = 'MailerNotConfiguredError'
  }
}

// Thrown, never swallowed -- createInvitation (world-invitations.ts) must
// surface a send failure to the GM as a clear, retryable error (via
// resend, which rotates the token), not silently drop it.
export class MailerSendError extends Error {
  constructor(cause: string) {
    super(`Failed to send invitation email: ${cause}`)
    this.name = 'MailerSendError'
  }
}

// Lazily created, cached, re-created only if the configuration actually
// changes -- same "cache the reusable unit, key it on what varies" shape
// server/utils/oidc.ts's getConfiguration already establishes for a
// different external dependency.
let cachedTransport: Transporter | null = null
let cachedKey: string | null = null

function getTransport(): { transport: Transporter; fromAddress: string; fromName: string } {
  const env = readSmtpEnv()
  if (!isMailerConfigured()) {
    throw new MailerNotConfiguredError()
  }

  const key = `${env.host}|${env.port}|${env.user}`
  if (!cachedTransport || cachedKey !== key) {
    cachedTransport = nodemailer.createTransport({
      host: env.host,
      port: env.port,
      // Port 465 is implicit TLS; anything else (587, etc.) uses STARTTLS,
      // which nodemailer negotiates itself when `secure` is false -- this
      // matches Sam's own already-verified Resend endpoint
      // (smtp.resend.com:465) while staying provider-neutral for any
      // other SMTP host an operator points this at, including a local
      // mail catcher that speaks plain SMTP on a non-TLS port.
      secure: env.port === 465,
      auth: { user: env.user, pass: env.pass }
    })
    cachedKey = key
  }

  return { transport: cachedTransport, fromAddress: env.fromAddress, fromName: env.fromName }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export type SendInvitationEmailInput = {
  to: string
  worldName: string
  acceptUrl: string
}

export async function sendInvitationEmail(input: SendInvitationEmailInput): Promise<void> {
  const { transport, fromAddress, fromName } = getTransport()

  try {
    await transport.sendMail({
      from: `"${fromName}" <${fromAddress}>`,
      to: input.to,
      subject: `You're invited to ${input.worldName} on Eldra`,
      text: [
        `You've been invited to join ${input.worldName} on Eldra.`,
        '',
        `Accept your invitation: ${input.acceptUrl}`,
        '',
        'This link expires in 7 days.'
      ].join('\n'),
      html: [
        `<p>You've been invited to join <strong>${escapeHtml(input.worldName)}</strong> on Eldra.</p>`,
        `<p><a href="${escapeHtml(input.acceptUrl)}">Accept your invitation</a></p>`,
        '<p>This link expires in 7 days.</p>'
      ].join('\n')
    })
  } catch (error: any) {
    throw new MailerSendError(error?.message || String(error))
  }
}

export type SendPasswordResetEmailInput = {
  to: string
  resetUrl: string
}

// Password Recovery for Invited Players. Deliberately gives no hint
// either way about whether `to` belongs to an eligible account -- the
// caller (password-reset.ts's requestPasswordReset) only calls this after
// already deciding to send, so this function's whole job is composing and
// delivering the message, not deciding whether one should exist.
export async function sendPasswordResetEmail(input: SendPasswordResetEmailInput): Promise<void> {
  const { transport, fromAddress, fromName } = getTransport()

  try {
    await transport.sendMail({
      from: `"${fromName}" <${fromAddress}>`,
      to: input.to,
      subject: 'Reset your Eldra password',
      text: [
        'A password reset was requested for your Eldra account.',
        '',
        `Reset your password: ${input.resetUrl}`,
        '',
        'This link expires in 30 minutes and can only be used once.',
        'If you did not request this, you can safely ignore this email.'
      ].join('\n'),
      html: [
        '<p>A password reset was requested for your Eldra account.</p>',
        `<p><a href="${escapeHtml(input.resetUrl)}">Reset your password</a></p>`,
        '<p>This link expires in 30 minutes and can only be used once.</p>',
        '<p>If you did not request this, you can safely ignore this email.</p>'
      ].join('\n')
    })
  } catch (error: any) {
    throw new MailerSendError(error?.message || String(error))
  }
}

// Test-only: forces a fresh transport on the next call so a mocked/
// re-pointed config does not leak across test files. Production never
// calls this.
export function resetMailerTransportForTesting(): void {
  cachedTransport = null
  cachedKey = null
}
