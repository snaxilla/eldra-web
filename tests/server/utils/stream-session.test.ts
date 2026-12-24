import { describe, expect, it } from 'vitest'
import { buildStreamSession, hashSessionKey, type StreamSessionDeps } from '../../../server/utils/stream-session'

const none = { local: '', eldra: '', directusAccess: '', directusRefresh: '' }
function deps(over: Partial<StreamSessionDeps> = {}): StreamSessionDeps {
  return {
    resolveLocal: async () => ({ accountId: 'a', resetGenerationAtIssue: 1 }),
    resolveEldra: async () => ({ accountId: 'a' }),
    getAccount: async () => ({ status: 'active', resetGeneration: 1 }),
    probeDirectus: async () => 'ok',
    ...over
  }
}

describe('stream session validation', () => {
  it('local session: revoked row, suspended account, or superseded generation all end the stream', async () => {
    const t = { ...none, local: 'L' }
    expect(await buildStreamSession(t, deps()).validate()).toBe('valid')
    expect(await buildStreamSession(t, deps({ resolveLocal: async () => null })).validate()).toBe('revoked')
    expect(await buildStreamSession(t, deps({ getAccount: async () => ({ status: 'suspended', resetGeneration: 1 }) })).validate()).toBe('revoked')
    expect(await buildStreamSession(t, deps({ getAccount: async () => ({ status: 'active', resetGeneration: 2 }) })).validate()).toBe('revoked')
  })

  it('Eldra OIDC session: revoked/expired row or inactive account ends the stream', async () => {
    const t = { ...none, eldra: 'E' }
    expect(await buildStreamSession(t, deps()).validate()).toBe('valid')
    expect(await buildStreamSession(t, deps({ resolveEldra: async () => null })).validate()).toBe('revoked')
    expect(await buildStreamSession(t, deps({ getAccount: async () => null })).validate()).toBe('revoked')
  })

  it('local session takes precedence and is never cross-trusted with a leftover legacy cookie', async () => {
    const t = { ...none, local: 'L', directusAccess: 'D' }
    const s = buildStreamSession(t, deps({ resolveLocal: async () => null, probeDirectus: async () => 'ok' }))
    expect(await s.validate()).toBe('revoked')
  })

  it('legacy Directus: a rejected access token asks for a reconnect through normal auth, not a silent keep', async () => {
    const t = { ...none, directusAccess: 'D' }
    expect(await buildStreamSession(t, deps({ probeDirectus: async () => 'rejected' })).validate()).toBe('refresh')
  })

  it('legacy Directus unreachable: tolerated twice, then the stream must renew', async () => {
    const s = buildStreamSession({ ...none, directusAccess: 'D' }, deps({ probeDirectus: async () => 'unreachable' }))
    expect(await s.validate()).toBe('valid')
    expect(await s.validate()).toBe('valid')
    expect(await s.validate()).toBe('refresh')
  })

  it('a stream with no credential at all is not valid', async () => {
    expect(await buildStreamSession(none, deps()).validate()).toBe('revoked')
  })

  it('exposes hashed credential keys only (never the raw token)', () => {
    const s = buildStreamSession({ ...none, local: 'secret-token' }, deps())
    expect(s.keys).toEqual([hashSessionKey('secret-token')])
    expect(JSON.stringify(s.keys)).not.toContain('secret-token')
  })
})
