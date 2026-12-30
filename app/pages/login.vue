<script setup lang="ts">
import { useAuth } from '~/composables/useAuth'
import { resolvePostLoginDestination } from '~/utils/safeRedirect'
definePageMeta({
  layout: false
})

const { login, state, fetchMe } = useAuth()
const route = useRoute()

// Authentication Flow Cleanup -- AUTHENTICATED USER VISITING LOGIN. Resolved
// here, in top-level <script setup> (blocking SSR + client-side navigation
// via Vue's Suspense), not `onMounted` -- an `onMounted` redirect would
// still paint the login form first on every server-rendered response,
// which is exactly the flicker this task's AUTHORITY/SSR REQUIREMENT rules
// out. A visitor who already has a valid session and lands on /login
// (a stale bookmark, browser back, or the "you must be signed in" link
// clicked after already signing in elsewhere) is sent straight to whatever
// they were actually trying to reach instead of being asked to log in
// again.
if (!state.value.ready) {
  await fetchMe()
}

if (state.value.authenticated) {
  await navigateTo(resolvePostLoginDestination(route.query.redirect))
}

// Accepts a Player's username OR an existing administrator's real email --
// see server/utils/players.ts's resolveLoginEmail for how the server tells
// the two apart. Named `username` (not `email`) throughout, per Username
// Login's own LOGIN UX section: "The page should speak entirely in terms
// of Username. No Directus terminology. No email terminology."
const username = ref('')
const password = ref('')
const loading = ref(false)
const errorMessage = ref('')

// OIDC (provider-agnostic Beta identity provider sign-in). The button
// below is shown ONLY when GET /api/auth/oidc/config reports `configured:
// true` -- server/utils/oidc.ts's own isOidcConfigured(), never a
// client-side guess. No issuer URL, client id, or secret ever reaches
// this page; `configured` is the only field that endpoint returns.
const { data: oidcConfig } = await useFetch('/api/auth/oidc/config')
const oidcConfigured = computed(() => !!oidcConfig.value?.configured)

// Password Recovery for Invited Players. `enabled` combines the real
// feature flag AND whether outbound mail is configured (no point linking
// to a flow that cannot deliver) -- see
// server/api/auth/forgot-password/config.get.ts's own header: this
// endpoint controls ONLY whether this link is shown, never a security
// decision any route itself makes.
const { data: passwordRecoveryConfig } = await useFetch('/api/auth/forgot-password/config')
const passwordRecoveryEnabled = computed(() => !!passwordRecoveryConfig.value?.enabled)

// Carries the SAME `?redirect=` this page already honors for the
// Directus form through to the OIDC flow, so "sign in with your identity
// provider" lands a visitor wherever middleware/auth.ts or admin.ts
// originally sent them here from. server/api/auth/oidc/login.get.ts
// re-validates this with the same safeRedirectTarget this page already
// imports -- a tampered value here is simply dropped server-side, never
// trusted because it round-tripped through this page first.
const oidcLoginHref = computed(() => {
  const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : ''
  return redirect ? `/api/auth/oidc/login?redirect=${encodeURIComponent(redirect)}` : '/api/auth/oidc/login'
})

// Generic, user-facing text for the reason codes
// server/api/auth/oidc/callback.get.ts redirects back with -- every one of
// those codes was already scrubbed of provider/library detail server-side
// (see server/utils/oidc.ts's completeAuthorizationCodeGrant); this is
// purely a code-to-sentence mapping, not a second place that decides what
// is safe to show.
const OIDC_ERROR_MESSAGES: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  'invalid-state': 'Your sign-in session could not be verified. Please try again.',
  'invalid-response': 'Identity provider response was incomplete. Please try again.',
  'not-configured': 'Identity provider sign-in is not configured.',
  'no-flow': 'Your sign-in session expired before it finished. Please try again.',
  'account-inactive': 'This account is inactive. Contact an administrator.'
}

const oidcErrorCode = typeof route.query.oidc_error === 'string' ? route.query.oidc_error : ''
if (oidcErrorCode) {
  errorMessage.value = OIDC_ERROR_MESSAGES[oidcErrorCode] || 'Sign-in was not completed. Please try again.'
}

async function submit() {
  errorMessage.value = ''
  loading.value = true

  try {
    await login(username.value, password.value)

    // Return the user to whatever route sent them here (recorded by
    // middleware/auth.ts or middleware/admin.ts), or the World Selection
    // page otherwise. Login's ONLY job is authenticating -- it no longer
    // has an opinion about role-based destinations (the previous
    // `admin_access ? '/admin' : '/'` branch routed every administrator
    // through the "ELDRA ADMIN TEST" diagnostic page on every login, which
    // is the exact defect Authentication Flow Cleanup traced and removed;
    // /admin remains reachable deliberately, via the sidebar's own "Admin"
    // link, just never as an automatic login destination).
    await navigateTo(resolvePostLoginDestination(route.query.redirect))
  } catch (error: any) {
    // A bare 401 says only "Unauthorized"; say what to fix instead. Other
    // failures (rate limiting, an unavailable server) keep their own message.
    const status = error?.statusCode ?? error?.status ?? error?.data?.statusCode
    errorMessage.value = status === 401
      ? 'That username, email or password is not right. Check it and try again.'
      : error?.data?.statusMessage ||
        error?.statusMessage ||
        'Login failed'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="min-h-screen bg-slate-950 text-slate-100">
    <div class="mx-auto flex min-h-dvh max-w-md items-center px-4 py-6 sm:px-6">
      <div class="w-full rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-2xl sm:p-8">
        <div class="mb-6">
          <div class="text-xs uppercase tracking-[0.3em] text-slate-400">
            Worldbuilding Hub
          </div>
          <h1 class="mt-2 text-3xl font-bold">
            Eldra Login
          </h1>
          <p class="mt-2 text-sm text-slate-400">
            Sign in to continue.
          </p>
        </div>

        <form class="space-y-4" :aria-busy="loading ? 'true' : undefined" @submit.prevent="submit">
          <div>
            <!-- "Username or Email": existing administrators still sign in
                 with a real email (Username Login's own REGRESSION section
                 permits this label specifically to avoid stranding them);
                 a Player created through Eldra only ever has a username. -->
            <label for="login-username" class="mb-2 block text-sm text-slate-300">Username or Email</label>
            <input
              id="login-username"
              v-model="username"
              name="username"
              type="text"
              autocomplete="username"
              autocapitalize="none"
              autocorrect="off"
              spellcheck="false"
              enterkeyhint="next"
              :aria-invalid="errorMessage ? 'true' : undefined"
              aria-describedby="login-error"
              class="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-base text-slate-100 outline-none ring-0 placeholder:text-slate-500 focus:border-slate-400 focus-visible:ring-2 focus-visible:ring-slate-400/50"
              placeholder="Username"
              required
            />
          </div>

          <div>
            <label for="login-password" class="mb-2 block text-sm text-slate-300">Password</label>
            <input
              id="login-password"
              v-model="password"
              name="password"
              type="password"
              autocomplete="current-password"
              enterkeyhint="go"
              :aria-invalid="errorMessage ? 'true' : undefined"
              aria-describedby="login-error"
              class="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-base text-slate-100 outline-none ring-0 placeholder:text-slate-500 focus:border-slate-400 focus-visible:ring-2 focus-visible:ring-slate-400/50"
              placeholder="••••••••"
              required
            />
          </div>

          <!-- Always present so the inputs' aria-describedby resolves; the
               message is announced when it appears. -->
          <p id="login-error" role="alert" :class="errorMessage ? 'rounded-xl border border-red-900 bg-red-950/60 px-4 py-3 text-sm text-red-300' : 'sr-only'">
            {{ errorMessage }}
          </p>

          <button
            type="submit"
            class="min-h-12 w-full rounded-xl bg-emerald-500 px-4 py-3 font-semibold text-slate-950 transition hover:bg-emerald-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 disabled:cursor-not-allowed disabled:opacity-70"
            :disabled="loading"
          >
            {{ loading ? 'Signing in...' : 'Sign In' }}
          </button>

          <NuxtLink
            v-if="passwordRecoveryEnabled"
            to="/forgot-password"
            class="block text-center text-sm text-slate-400 hover:text-slate-200"
          >
            Forgot password?
          </NuxtLink>
        </form>

        <!-- Shown only when an OIDC provider (e.g. Authentik, Zitadel --
             never named here, per this task's provider-agnostic
             requirement) is configured server-side. A plain navigation,
             not a form submit: the browser needs to actually leave this
             page for the provider's own login UI. -->
        <template v-if="oidcConfigured">
          <div class="my-6 flex items-center gap-3 text-xs uppercase tracking-wide text-slate-500">
            <span class="h-px flex-1 bg-slate-800" />
            <span>or</span>
            <span class="h-px flex-1 bg-slate-800" />
          </div>

          <a
            :href="oidcLoginHref"
            class="block w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-semibold text-slate-100 transition hover:border-slate-500"
          >
            Sign in with your identity provider
          </a>
        </template>
      </div>
    </div>
  </div>
</template>
