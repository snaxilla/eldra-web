<script setup lang="ts">
// PUBLIC -- Password Recovery for Invited Players. Styling matches
// login.vue's own card convention. ALWAYS shows the identical generic
// confirmation after submit, regardless of what the server actually did
// with the address -- see server/utils/password-reset.ts's own header for
// the anti-enumeration rationale this page must not undermine by, say,
// showing a different message for a network/validation failure.
definePageMeta({
  layout: false
})

const email = ref('')
const submitting = ref(false)
const submitted = ref(false)
const GENERIC_MESSAGE = 'If that email address belongs to an account eligible for password recovery, a reset link has been sent.'

async function submit() {
  submitting.value = true

  try {
    await $fetch('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: email.value }
    })
  } catch {
    // Deliberately ignored -- the confirmation below is shown regardless
    // of outcome, including a network/server failure. Anything else would
    // let a caller distinguish "this failed" from "this succeeded," which
    // is exactly the signal this page must never carry.
  } finally {
    submitting.value = false
    submitted.value = true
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
            Reset your password
          </h1>
          <p class="mt-2 text-sm text-slate-400">
            Enter the email address on your account and we'll send you a link to reset your password.
          </p>
        </div>

        <div
          v-if="submitted"
          class="rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-3 text-sm text-slate-300"
        >
          {{ GENERIC_MESSAGE }}
        </div>

        <form
          v-else
          class="space-y-4"
          @submit.prevent="submit"
        >
          <div>
            <label class="mb-2 block text-sm text-slate-300">Email</label>
            <input
              v-model="email"
              type="email"
              autocomplete="email"
              class="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none ring-0 placeholder:text-slate-500 focus:border-slate-500"
              placeholder="you@example.com"
              required
            >
          </div>

          <button
            type="submit"
            class="w-full rounded-xl bg-emerald-500 px-4 py-3 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-70"
            :disabled="submitting"
          >
            {{ submitting ? 'Sending…' : 'Send reset link' }}
          </button>
        </form>

        <NuxtLink
          to="/login"
          class="mt-6 block text-center text-sm text-slate-400 hover:text-slate-200"
        >
          Back to sign in
        </NuxtLink>
      </div>
    </div>
  </div>
</template>
