// Security correction -- this route previously hardcoded a live Directus
// base URL and service token directly in source (committed to git
// history). Reuses the SAME server-side runtime-config access its own
// sibling, app-settings.patch.ts, already uses -- no new config
// mechanism invented. Authorization is deliberately unchanged: this
// route has no explicit requireCapability of its own, but
// server/middleware/authorize.ts already denies every non-public
// /api/** request without a resolved Principal, so "any authenticated
// user may read app settings, only platform.settings.manage may write
// them" was -- and remains -- the existing, intentional asymmetry with
// the PATCH sibling. Not touched here.
export default defineEventHandler(async () => {
  const config = useRuntimeConfig()
  const baseUrl = String(config.public.directusUrl || '').replace(/\/$/, '')
  const token = String(config.directusToken || '')

  if (!baseUrl || !token) {
    throw createError({ statusCode: 500, statusMessage: 'Missing Directus configuration' })
  }

  const res = await fetch(
    `${baseUrl}/items/app_settings?limit=1&fields=*`,
    {
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  )

  const json = await res.json()

  if (!res.ok) {
    throw createError({
      statusCode: res.status,
      statusMessage: json?.errors?.[0]?.message || json?.message || 'Failed to load app settings'
    })
  }

  const record = json.data?.[0] || null

  return {
    ...record,
    sidebar_image_url: record?.sidebar_image ? `/api/assets/${record.sidebar_image}` : null
  }
})
