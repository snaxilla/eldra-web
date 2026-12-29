<script setup lang="ts">
// Presentational flow for an invite LINK (link / QR joining), rendered inside
// the public invitation page's card. State lives in useInviteLinkJoin.
import { useInviteLinkJoin, type InviteLinkPreview } from '~/composables/useInviteLinkJoin'

const props = defineProps<{
  token: string
  preview: InviteLinkPreview
}>()
const emit = defineEmits<{ refresh: [] }>()

const tokenRef = computed(() => props.token)
const {
  joined, characters, busy, error, placedCharacterId, signedIn, signInHref, returnPath, join, place, register
} = useInviteLinkJoin(tokenRef, async () => emit('refresh'))

const REASON_MESSAGE: Record<string, string> = {
  'not-found': 'This invite link is not valid.',
  expired: 'This invite link has expired. Ask your GM for a new one.',
  revoked: 'This invite link has been revoked. Ask your GM for a new one.',
  exhausted: 'This invite link has reached its limit. Ask your GM for a new one.',
  unavailable: 'The place this link leads to is no longer available. Ask your GM.'
}

const showCreate = ref(false)
const form = reactive({ displayName: '', email: '', password: '', passwordConfirmation: '' })

const worldHref = computed(() => (joined.value ? `/worlds/${joined.value.worldId}` : '/'))
const createCharacterHref = computed(() =>
  joined.value ? `/worlds/${joined.value.worldId}/characters/create-v2?returnTo=${encodeURIComponent(returnPath.value)}` : '/'
)
const hasParty = computed(() => Boolean(joined.value?.partyId))
const destination = computed(() => {
  if (!props.preview.valid) return ''
  const p = props.preview
  return [p.worldName, p.campaignName, p.partyName].filter(Boolean).join(' › ')
})

const inputClass = 'w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-base text-slate-100 outline-none placeholder:text-slate-500 focus:border-slate-500'
const primaryClass = 'block w-full rounded-xl border border-amber-700/60 bg-amber-900/30 px-4 py-3 text-center text-base font-semibold text-amber-100 transition hover:border-amber-500 disabled:opacity-50'
const secondaryClass = 'block w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center text-base font-semibold text-slate-100 transition hover:border-slate-500'
</script>

<template>
  <div data-testid="invite-link-join">
    <div
      v-if="!preview.valid"
      class="rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-3 text-sm text-slate-300"
      data-testid="invite-link-unavailable"
    >
      {{ REASON_MESSAGE[preview.reason] }}
    </div>

    <template v-else>
      <p class="text-sm text-slate-400">
        You've been invited to join
      </p>
      <p
        class="mt-1 text-lg font-semibold text-slate-100"
        data-testid="invite-link-destination"
      >
        {{ destination }}
      </p>

      <p
        v-if="error"
        class="mt-4 rounded-xl border border-red-900 bg-red-950/60 px-4 py-3 text-sm text-red-300"
        role="alert"
      >
        {{ error }}
      </p>

      <!-- Signed out: sign in, or create an Account (invite-gated). -->
      <div
        v-if="!signedIn"
        class="mt-5 space-y-3"
      >
        <NuxtLink
          :to="signInHref"
          :class="primaryClass"
          data-testid="invite-link-sign-in"
        >
          Sign in to join
        </NuxtLink>

        <button
          v-if="!showCreate"
          type="button"
          :class="secondaryClass"
          data-testid="invite-link-show-create"
          @click="showCreate = true"
        >
          New here? Create an account
        </button>

        <form
          v-else
          class="space-y-3"
          @submit.prevent="register(form)"
        >
          <input
            v-model="form.displayName"
            type="text"
            autocomplete="name"
            placeholder="Display name"
            :class="inputClass"
            required
          >
          <input
            v-model="form.email"
            type="email"
            autocomplete="email"
            placeholder="Email"
            :class="inputClass"
            required
          >
          <input
            v-model="form.password"
            type="password"
            autocomplete="new-password"
            placeholder="Password (8+ characters)"
            :class="inputClass"
            required
          >
          <input
            v-model="form.passwordConfirmation"
            type="password"
            autocomplete="new-password"
            placeholder="Confirm password"
            :class="inputClass"
            required
          >
          <button
            type="submit"
            :class="primaryClass"
            :disabled="busy"
            data-testid="invite-link-create-account"
          >
            {{ busy ? 'Creating…' : 'Create account' }}
          </button>
          <p class="text-xs text-slate-500">
            Creating an account does not join you yet — you'll confirm on the next step.
          </p>
        </form>
      </div>

      <!-- Signed in, not yet joined: the explicit Join. -->
      <div
        v-else-if="!joined"
        class="mt-5 space-y-3"
      >
        <button
          type="button"
          :class="primaryClass"
          :disabled="busy"
          data-testid="invite-link-join-button"
          @click="join"
        >
          {{ busy ? 'Joining…' : preview.alreadyAccepted ? 'Continue' : 'Join' }}
        </button>
        <p class="text-xs text-slate-500">
          You'll join as a Player. Nothing changes until you press {{ preview.alreadyAccepted ? 'Continue' : 'Join' }}.
        </p>
      </div>

      <!-- Joined. -->
      <div
        v-else
        class="mt-5 space-y-3"
        data-testid="invite-link-joined"
      >
        <p
          v-if="!joined.worldRole"
          class="rounded-xl border border-amber-900 bg-amber-950/40 px-4 py-3 text-sm text-amber-200"
        >
          Your access to this World was removed. Ask your GM to add you back.
        </p>

        <template v-else>
          <p class="text-sm text-slate-300">
            You're in. {{ joined.campaignId ? 'Choose the character you will play.' : '' }}
          </p>

          <template v-if="joined.campaignId && joined.campaignMember">
            <ul
              v-if="characters.length"
              class="space-y-2"
              data-testid="invite-link-characters"
            >
              <li
                v-for="character in characters"
                :key="character.id"
                class="flex items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-950 px-4 py-3"
              >
                <span class="min-w-0 truncate text-slate-100">{{ character.title || 'Unnamed character' }}</span>
                <span
                  v-if="character.placedHere && (!hasParty || character.partyId === joined.partyId)"
                  class="shrink-0 text-xs text-emerald-300"
                >
                  {{ hasParty ? 'In the party' : 'Placed' }}
                </span>
                <button
                  v-else
                  type="button"
                  class="shrink-0 rounded-lg border border-amber-700/60 px-3 py-2 text-sm font-semibold text-amber-100 disabled:opacity-50"
                  :disabled="busy"
                  :data-testid="`invite-link-place-${character.id}`"
                  @click="place(character.id)"
                >
                  {{ hasParty ? 'Join party' : 'Use' }}
                </button>
              </li>
            </ul>
            <p
              v-else
              class="text-sm text-slate-400"
            >
              You don't have a character in this World yet.
            </p>
            <NuxtLink
              :to="createCharacterHref"
              :class="secondaryClass"
              data-testid="invite-link-create-character"
            >
              Create a new character
            </NuxtLink>
          </template>

          <NuxtLink
            :to="worldHref"
            :class="primaryClass"
            data-testid="invite-link-enter-world"
          >
            Enter {{ preview.worldName }}
          </NuxtLink>
          <span
            v-if="placedCharacterId"
            class="sr-only"
          >Character placed</span>
        </template>
      </div>
    </template>
  </div>
</template>
