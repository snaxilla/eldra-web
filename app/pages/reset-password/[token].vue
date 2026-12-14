<script setup lang="ts">
// PUBLIC -- Password Recovery for Invited Players. Styling matches
// app/pages/invitations/[token].vue's own card convention.
//
// Opening this page only ever PREVIEWS the link -- GET
// /api/auth/reset-password/:token never mutates or consumes it. Submitting
// the form is the only thing that calls the state-changing confirm
// endpoint.
definePageMeta({
  layout: false
})

type PreviewReason = 'not-found' | 'already-used' | 'expired' | 'account-blocked'
type Preview = { valid: true } | { valid: false; reason: PreviewReason }

const route = useRoute()
const token = computed(() => String(route.params.token || ''))

const { data: preview, pending: previewPending, error: previewError } = await useFetch<Preview>(`/api/auth/reset-password/${token.value}`)

const password = ref('')
const passwordConfirmation = ref('')
const submitting = ref(false)
const submitError = ref('')
const succeeded = ref(false)
// Terminal failures replace the form entirely, same as an invalid preview
// -- no retry affordance for a reason that resubmitting cannot fix.
const terminalSubmitReason = ref<PreviewReason | 'reset-in-progress' | null>(null)

const PREVIEW_MESSAGE: Record<PreviewReason, string> = {
  'not-found': 'This reset link is not valid.',
  'already-used': 'This reset link has already been used.',
  expired: 'This reset link has expired. Request a new one.',
  'account-blocked': 'This account needs administrator review before a password reset can continue.'
}

async function submit() {
  submitError.value = ''
  terminalSubmitReason.value = null

  if (password.value !== passwordConfirmation.value) {
    submitError.value = 'Passwords do not match.'
    return
  }

  submitting.value = true

  try {
    await $fetch(`/api/auth/reset-password/${token.value}`, {
      method: 'POST',
      body: {
        password: password.value,
        passwordConfirmation: passwordConfirmation.value
      }
    })
    succeeded.value = true
  } catch (error: any) {
    const reason = error?.data?.data?.reason || error?.data?.reason || ''
    submitError.value = error?.data?.statusMessage || error?.statusMessage || 'Could not reset your password.'
    if (reason === 'not-found' || reason === 'already-used' || reason === 'expired' || reason === 'account-blocked' || reason === 'reset-in-progress') {
      terminalSubmitReason.value = reason
    }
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
            Set a new password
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
          This reset link could not be checked. Please try again later.
        </div>

        <template v-else-if="preview">
          <div
            v-if="!preview.valid"
            class="rounded-xl border px-4 py-3 text-sm"
            :class="preview.reason === 'account-blocked' ? 'border-amber-900 bg-amber-950/40 text-amber-200' : 'border-slate-700 bg-slate-800/60 text-slate-300'"
          >
            {{ PREVIEW_MESSAGE[preview.reason] }}
          </div>
          <NuxtLink
            v-if="!preview.valid"
            to="/forgot-password"
            class="mt-4 block w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-semibold text-slate-100 transition hover:border-slate-500"
          >
            Request a new link
          </NuxtLink>

          <template v-else-if="preview.valid">
            <div
              v-if="succeeded"
              class="rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-3 text-sm text-slate-300"
            >
              Your password has been reset. You can now sign in with your new password.
            </div>
            <NuxtLink
              v-if="succeeded"
              to="/login"
              class="mt-4 block w-full rounded-xl bg-emerald-500 px-4 py-3 text-center font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              Sign In
            </NuxtLink>

            <template v-else>
              <div
                v-if="terminalSubmitReason"
                class="rounded-xl border px-4 py-3 text-sm"
                :class="terminalSubmitReason === 'account-blocked' ? 'border-amber-900 bg-amber-950/40 text-amber-200' : 'border-slate-700 bg-slate-800/60 text-slate-300'"
              >
                {{ submitError }}
              </div>
              <NuxtLink
                v-if="terminalSubmitReason === 'expired' || terminalSubmitReason === 'already-used' || terminalSubmitReason === 'not-found'"
                to="/forgot-password"
                class="mt-4 block w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-semibold text-slate-100 transition hover:border-slate-500"
              >
                Request a new link
              </NuxtLink>

              <form
                v-else
                class="space-y-4"
                @submit.prevent="submit"
              >
                <div>
                  <label class="mb-2 block text-sm text-slate-300">New Password</label>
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
                  <label class="mb-2 block text-sm text-slate-300">Confirm New Password</label>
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
                  {{ submitting ? 'Resetting…' : 'Reset Password' }}
                </button>
              </form>
            </template>
          </template>
        </template>
      </div>
    </div>
  </div>
</template>
