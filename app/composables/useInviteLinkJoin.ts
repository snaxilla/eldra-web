// Client state machine for joining a World through an invite link (link /
// QR joining). Page/component stay presentational. Every call that changes
// anything is an explicit user action; opening the page only previews.
//
// Steps the UI walks: sign in or create an Account (invite-gated) -> press
// Join (the ONLY call that grants access and consumes a use) -> choose or
// create a character (only when the link has a Campaign) -> enter the World.
import { useAuth } from '~/composables/useAuth'

export type InviteLinkPreview =
  | {
      valid: true
      kind: 'link'
      worldId: string
      worldName: string
      campaignName: string | null
      partyName: string | null
      alreadyAccepted: boolean
    }
  | { valid: false; kind: 'link'; reason: 'not-found' | 'expired' | 'revoked' | 'exhausted' | 'unavailable' }

export type OnboardingCharacter = { id: string; title: string; placedHere: boolean; partyId: string | null }

type JoinState = {
  worldId: string
  campaignId: string | null
  partyId: string | null
  worldRole: string | null
  campaignMember: boolean
}

function errorMessage(error: unknown, fallback: string): string {
  const e = error as { data?: { statusMessage?: string }; statusMessage?: string; message?: string } | null
  return e?.data?.statusMessage || e?.statusMessage || e?.message || fallback
}

export function useInviteLinkJoin(token: Ref<string>, refreshPreview: () => Promise<unknown>) {
  const { state, fetchMe, login } = useAuth()

  const joined = ref<JoinState | null>(null)
  const characters = ref<OnboardingCharacter[]>([])
  const busy = ref(false)
  const error = ref('')
  const placedCharacterId = ref<string | null>(null)

  const returnPath = computed(() => `/invitations/${token.value}`)
  // Same-site path only; login.vue validates it again with safeRedirectTarget.
  const signInHref = computed(() => `/login?redirect=${encodeURIComponent(returnPath.value)}`)
  const signedIn = computed(() => Boolean(state.value.authenticated))

  async function loadOnboarding() {
    try {
      const result = await $fetch<{ characters: OnboardingCharacter[] }>('/api/invitations/link/onboarding', {
        method: 'POST',
        body: { token: token.value }
      })
      characters.value = result.characters || []
    } catch (e) {
      characters.value = []
      error.value = errorMessage(e, 'Could not load your characters.')
    }
  }

  // The explicit acceptance. Also the (write-free) resume for an Account
  // that already accepted: the server reports its CURRENT access and never
  // restores anything a manager removed.
  async function join() {
    error.value = ''
    busy.value = true
    try {
      const result = await $fetch<JoinState & { ok: boolean }>('/api/invitations/link/join', {
        method: 'POST',
        body: { token: token.value }
      })
      joined.value = {
        worldId: String(result.worldId),
        campaignId: result.campaignId,
        partyId: result.partyId,
        worldRole: result.worldRole,
        campaignMember: result.campaignMember
      }
      if (result.worldRole && result.campaignId && result.campaignMember) {
        await loadOnboarding()
      }
    } catch (e) {
      error.value = errorMessage(e, 'Could not join.')
      await refreshPreview()
    } finally {
      busy.value = false
    }
  }

  async function place(characterId: string) {
    error.value = ''
    busy.value = true
    try {
      await $fetch('/api/invitations/link/place', { method: 'POST', body: { token: token.value, characterId } })
      placedCharacterId.value = characterId
      await loadOnboarding()
    } catch (e) {
      error.value = errorMessage(e, 'Could not place that character.')
    } finally {
      busy.value = false
    }
  }

  // Invite-gated Account creation. Creates the Account only, then signs in
  // through the ordinary login; the Player still presses Join afterwards.
  async function register(form: { displayName: string; email: string; password: string; passwordConfirmation: string }) {
    error.value = ''
    if (form.password !== form.passwordConfirmation) {
      error.value = 'Password and confirmation do not match.'
      return
    }
    busy.value = true
    try {
      await $fetch('/api/invitations/link/register', { method: 'POST', body: { token: token.value, ...form } })
    } catch (e) {
      error.value = errorMessage(e, 'Could not create your account.')
      busy.value = false
      return
    }
    try {
      await login(form.email, form.password)
      await fetchMe()
      await refreshPreview()
    } catch {
      // The Account exists; only the automatic sign-in failed.
      error.value = 'We could not sign you in. If you already have an account with that email, use Sign in above; otherwise check your details and try again.'
    } finally {
      busy.value = false
    }
  }

  return { joined, characters, busy, error, placedCharacterId, signedIn, signInHref, returnPath, join, place, register }
}
