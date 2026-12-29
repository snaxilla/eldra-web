<script setup lang="ts">
// PUBLIC acceptance page -- Player Onboarding Pass 2 (Email Invite Flow).
// No `middleware` entry in definePageMeta (auth/admin middleware is
// opt-in per-page in this codebase -- see app/pages/login.vue's own
// identical omission), which is what keeps this route public. Styling
// matches login.vue's own card convention.
//
// Opening this page only ever PREVIEWS the invite -- it never consumes it
// or grants membership by itself (GET /api/invitations/:token is a pure
// read). Submitting the form is the only thing that calls the
// state-changing accept endpoint.
import { useAuth } from '~/composables/useAuth'
import InviteLinkJoin from '~/components/invitations/InviteLinkJoin.vue'
import type { InviteLinkPreview } from '~/composables/useInviteLinkJoin'

definePageMeta({
  layout: false
})

type PreviewReason = 'not-found' | 'expired' | 'revoked' | 'needs-review' | 'already-accepted'

type Preview =
  | { valid: true; worldName: string; email: string; role: string }
  | { valid: false; reason: PreviewReason }

const route = useRoute()
const token = computed(() => String(route.params.token || ''))

const { state, fetchMe } = useAuth()
if (!state.value.ready) {
  await fetchMe()
}

const { data: rawPreview, pending: previewPending, error: previewError, refresh: refreshPreview } = await useFetch<Preview | InviteLinkPreview>(`/api/invitations/${token.value}`)

// A shareable invite link (link / QR joining) shares this URL space with
// email invitations; its preview carries `kind: 'link'`. Email previews
// never do, so the email flow below is unchanged.
const linkPreview = computed(() => {
  const value = rawPreview.value as InviteLinkPreview | null
  return value && value.kind === 'link' ? value : null
})
const preview = computed(() => (linkPreview.value ? null : (rawPreview.value as Preview | null)))

const displayName = ref('')
const password = ref('')
const passwordConfirmation = ref('')
const submitting = ref(false)
const submitError = ref('')
// Set only for the one outcome the approved plan allows a retry wording
// for -- a fresh lease held by a concurrent in-flight request. Every
// other failure (needs-review, already-accepted, etc.) replaces the form
// with a terminal message instead -- see `terminalReason` below.
const submitReason = ref('')

const PREVIEW_MESSAGE: Record<PreviewReason, string> = {
  'not-found': 'This invitation link is not valid.',
  expired: 'This invitation has expired. Ask your GM to send a new one.',
  revoked: 'This invitation has been revoked.',
  'needs-review': 'This invitation needs administrator review before it can be used. Contact your GM.',
  'already-accepted': "This invitation has already been completed."
}

// Terminal submit outcomes replace the form entirely, same as an invalid
// preview -- no retry button, no suggestion to resubmit, per the approved
// plan's explicit instruction for needs-review and already-accepted.
const terminalSubmitReason = computed<PreviewReason | 'already-signed-in' | null>(() => {
  const reason = submitReason.value
  if (reason === 'needs-review' || reason === 'already-accepted' || reason === 'not-found' || reason === 'revoked' || reason === 'expired' || reason === 'already-signed-in') {
    return reason as PreviewReason | 'already-signed-in'
  }
  return null
})

async function submit() {
  submitError.value = ''
  submitReason.value = ''

  if (password.value !== passwordConfirmation.value) {
    submitError.value = 'Password and confirmation do not match.'
    return
  }

  submitting.value = true

  try {
    await $fetch(`/api/invitations/${token.value}/accept`, {
      method: 'POST',
      body: {
        displayName: displayName.value,
        password: password.value,
        passwordConfirmation: passwordConfirmation.value
      },
      credentials: 'include'
    })

    // The server already set session cookies (step 7) -- refresh the
    // client's own auth state from them rather than trusting the accept
    // response shape directly, matching login.vue's own post-login flow.
    await fetchMe()
    await navigateTo('/')
  } catch (error: any) {
    const reason = error?.data?.data?.reason || error?.data?.reason || ''
    submitReason.value = reason
    submitError.value = error?.data?.statusMessage || error?.statusMessage || 'Could not accept this invitation.'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="min-h-screen bg-slate-950 text-slate-100">
    <div class="mx-auto flex min-h-screen max-w-md items-center px-6">
      <div class="w-full rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl">
        <div class="mb-6">
          <div class="text-xs uppercase tracking-[0.3em] text-slate-400">
            Eldra
          </div>
          <h1 class="mt-2 text-3xl font-bold">
            Accept Invitation
          </h1>
        </div>

        <div
          v-if="previewPending"
          class="text-sm text-slate-400"
        >
          Loading...
        </div>

        <div
          v-else-if="previewError"
          class="rounded-xl border border-red-900 bg-red-950/60 px-4 py-3 text-sm text-red-300"
        >
          This invitation link could not be checked. Please try again later.
        </div>

        <InviteLinkJoin
          v-else-if="linkPreview"
          :token="token"
          :preview="linkPreview"
          @refresh="refreshPreview"
        />

        <!-- Already signed in -- a hard block, never an offer to create a
             second account. Checked ahead of the preview result on
             purpose: this message applies regardless of what the
             invitation itself says. -->
        <div
          v-else-if="state.authenticated"
          class="rounded-xl border border-amber-900 bg-amber-950/40 px-4 py-3 text-sm text-amber-200"
        >
          You're currently signed in. Sign out to accept this invitation.
        </div>

        <template v-else-if="preview">
          <div
            v-if="!preview.valid"
            class="rounded-xl border px-4 py-3 text-sm"
            :class="preview.reason === 'needs-review' ? 'border-amber-900 bg-amber-950/40 text-amber-200' : 'border-slate-700 bg-slate-800/60 text-slate-300'"
          >
            {{ PREVIEW_MESSAGE[preview.reason] }}
          </div>
          <NuxtLink
            v-if="!preview.valid && preview.reason === 'already-accepted'"
            to="/login"
            class="mt-4 block w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-semibold text-slate-100 transition hover:border-slate-500"
          >
            Sign In
          </NuxtLink>

          <template v-else-if="preview.valid">
            <p class="mb-5 text-sm text-slate-400">
              You've been invited to join <strong class="text-slate-200">{{ preview.worldName }}</strong>
              as a Player ({{ preview.email }}). Set a password to finish joining.
            </p>

            <!-- Terminal submit outcome -- replaces the form, no retry
                 affordance, matching the preview's own invalid state. -->
            <div
              v-if="terminalSubmitReason"
              class="rounded-xl border px-4 py-3 text-sm"
              :class="terminalSubmitReason === 'needs-review' ? 'border-amber-900 bg-amber-950/40 text-amber-200' : 'border-slate-700 bg-slate-800/60 text-slate-300'"
            >
              {{ submitError }}
            </div>
            <NuxtLink
              v-if="terminalSubmitReason === 'already-accepted'"
              to="/login"
              class="mt-4 block w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-semibold text-slate-100 transition hover:border-slate-500"
            >
              Sign In
            </NuxtLink>

            <form
              v-else
              class="space-y-4"
              @submit.prevent="submit"
            >
              <div>
                <label class="mb-2 block text-sm text-slate-300">Display Name</label>
                <input
                  v-model="displayName"
                  type="text"
                  autocomplete="name"
                  class="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none ring-0 placeholder:text-slate-500 focus:border-slate-500"
                  placeholder="Your name"
                  required
                >
              </div>

              <div>
                <label class="mb-2 block text-sm text-slate-300">Password</label>
                <input
                  v-model="password"
                  type="password"
                  autocomplete="new-password"
                  class="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none ring-0 placeholder:text-slate-500 focus:border-slate-500"
                  placeholder="••••••••"
                  required
                >
              </div>

              <div>
                <label class="mb-2 block text-sm text-slate-300">Confirm Password</label>
                <input
                  v-model="passwordConfirmation"
                  type="password"
                  autocomplete="new-password"
                  class="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none ring-0 placeholder:text-slate-500 focus:border-slate-500"
                  placeholder="••••••••"
                  required
                >
              </div>

              <p
                v-if="submitError"
                class="rounded-xl border border-red-900 bg-red-950/60 px-4 py-3 text-sm text-red-300"
              >
                {{ submitError }}
              </p>

              <button
                type="submit"
                class="w-full rounded-xl bg-emerald-500 px-4 py-3 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-70"
                :disabled="submitting"
              >
                {{ submitting ? 'Joining…' : 'Accept Invitation' }}
              </button>
            </form>
          </template>
        </template>
      </div>
    </div>
  </div>
</template>
