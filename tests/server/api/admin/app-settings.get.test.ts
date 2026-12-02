// Unit tests for GET /api/admin/app-settings
// (server/api/admin/app-settings.get.ts).
//
// Security correction follow-up: this route previously contacted
// Directus with a HARDCODED production base URL and bearer token
// literally in source (committed to git history). These tests prove the
// corrected handler only ever reads Directus configuration from
// `useRuntimeConfig()` -- never a literal -- and fails closed with a
// clear server error when that configuration is missing, rather than
// falling back to any hardcoded value. Deliberately no test reproduces
// the retired credential literal itself, matching the established
// precedent for this exact bug class (see
// tests/server/api/uploads/image.post.test.ts's own header) -- "never
// sent with a hardcoded value" is the property that matters, proven
// without ever typing the old value anywhere.
//
// This route has no explicit h3/useRuntimeConfig imports of its own
// (it uses Nitro's bare auto-import globals, like every other
// `useRuntimeConfig()` call site in this codebase -- confirmed none of
// them import it explicitly). Rather than changing the route's import
// style only to make it testable (out of scope for a bounded security
// fix), this file stubs those globals directly, the same general
// technique tests/server/api/worlds/[id]/index.get.test.ts already uses
// for `fetch`.
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('defineEventHandler', (fn: (...args: any[]) => any) => fn)

const handlerModule = await import('../../../../server/api/admin/app-settings.get')
const handler = handlerModule.default

const fetchMock = vi.fn()
let runtimeConfig: any

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('createError', (opts: { statusCode: number; statusMessage: string }) => {
    const error: any = new Error(opts.statusMessage)
    error.statusCode = opts.statusCode
    error.statusMessage = opts.statusMessage
    return error
  })
  runtimeConfig = { public: { directusUrl: 'https://disposable.example.test' }, directusToken: 'test-service-token' }
  vi.stubGlobal('useRuntimeConfig', () => runtimeConfig)
})

describe('GET /api/admin/app-settings -- credential source', () => {
  it('reads the Directus base URL and token from useRuntimeConfig, not a literal', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: 1, sidebar_image: null }] }) })

    await handler()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('https://disposable.example.test/items/app_settings?limit=1&fields=*')
    expect(options.headers.Authorization).toBe('Bearer test-service-token')
  })

  it('fails closed with a 500 and never calls fetch when the Directus URL is missing', async () => {
    runtimeConfig = { public: { directusUrl: '' }, directusToken: 'test-service-token' }

    await expect(handler()).rejects.toMatchObject({ statusCode: 500, statusMessage: 'Missing Directus configuration' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails closed with a 500 and never calls fetch when the Directus token is missing', async () => {
    runtimeConfig = { public: { directusUrl: 'https://disposable.example.test' }, directusToken: '' }

    await expect(handler()).rejects.toMatchObject({ statusCode: 500, statusMessage: 'Missing Directus configuration' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves the existing response shape (record fields plus derived sidebar_image_url)', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: 1, sidebar_image: 'file-123', theme: 'dark' }] }) })

    const result = await handler()

    expect(result).toEqual({ id: 1, sidebar_image: 'file-123', theme: 'dark', sidebar_image_url: '/api/assets/file-123' })
  })

  it('propagates a Directus error response as the same statusCode/statusMessage shape as before', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ errors: [{ message: 'Forbidden' }] }) })

    await expect(handler()).rejects.toMatchObject({ statusCode: 403, statusMessage: 'Forbidden' })
  })
})
