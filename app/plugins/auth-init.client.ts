import { defineNuxtPlugin, navigateTo, useRoute } from '#app'
import { watch } from 'vue'
import { useAuth } from '~/composables/useAuth'
import { buildLoginRedirect, shouldRedirectToLoginAfterSessionLoss } from '~/utils/safeRedirect'

export default defineNuxtPlugin(async () => {
  const route = useRoute()
  const { state, fetchMe } = useAuth()

  async function ensureAuthLoaded() {
    // Captured BEFORE fetchMe() mutates `state` in place -- this is the
    // only way to tell "never logged in" (middleware/auth.ts's own job,
    // not this plugin's) apart from "WAS logged in a moment ago, and just
    // stopped being" (see the redirect below).
    const wasAuthenticated = state.value.ready && state.value.authenticated

    try {
      await fetchMe()
    } catch {
      state.value.ready = true
      state.value.authenticated = false
      state.value.user = null
    }

    // SESSION-LOSS MID-SPA-SESSION (production regression, 2026-12-17):
    // middleware/auth.ts and middleware/admin.ts only call fetchMe() when
    // `state.value.ready` is still false -- once it flips true (the first
    // successful resolution, login or initial load) every later
    // client-side navigation's route guard trusts the CACHED
    // `authenticated` flag and never re-validates. This watcher is what
    // actually re-validates on every navigation, but it only ever updated
    // `state` -- nothing acted on a true -> false transition, so a session
    // that died mid-session (expiry, revocation, or the refresh-token race
    // documented in server/utils/directus.ts's refreshDirectusSession) left
    // the workspace shell mounted on whatever page the user was on while
    // every data fetch behind it kept 401ing with "Authentication
    // required" -- confirmed as the reported symptom ("the app continued
    // showing its workspace shell instead of recovering the session or
    // directing Sam to sign in"). Reuses the exact same buildLoginRedirect
    // helper middleware/auth.ts/admin.ts already use, so the return path
    // behaves identically whether the loss is caught at route entry or
    // detected here, mid-session. The decision itself is a pure function
    // (safeRedirect.ts) so it is directly unit-tested without mocking
    // Nuxt's plugin runtime.
    if (shouldRedirectToLoginAfterSessionLoss({ wasAuthenticated, isAuthenticated: state.value.authenticated, currentPath: route.path })) {
      await navigateTo(buildLoginRedirect(route.fullPath))
    }
  }

  if (!state.value.ready) {
    await ensureAuthLoaded()
  }

  watch(
    () => route.fullPath,
    async () => {
      await ensureAuthLoaded()
    }
  )
})
