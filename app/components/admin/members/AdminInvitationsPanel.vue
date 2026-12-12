<script setup lang="ts">
// Game Admin Members tab -- Player Onboarding Pass 2 (Email Invite Flow).
// Sibling to AdminMembersPanel.vue (deliberately NOT merged into it --
// the approved plan calls for a new component, composed alongside the
// existing one in app/pages/worlds/[id]/admin.vue). Matches that
// component's own styling/fetch-pattern conventions exactly: refresh the
// whole list from the server after every write, per-row pending flags
// keyed by invitation id, inline row-level error text.
//
// Email invites only -- no copy-the-link fallback (see the approved
// plan's own "Decisions" section). The raw token is never returned by any
// of these endpoints and never shown here; it only ever exists inside the
// emailed link itself.
const props = defineProps<{
  worldId: string | number
}>()

const worldId = computed(() => String(props.worldId || ''))

type InvitationStatus = 'issued' | 'claimed' | 'needs_review' | 'accepted' | 'revoked' | 'expired'

type Invitation = {
  id: string
  worldId: string
  email: string
  role: string
  status: InvitationStatus
  reviewReason: string | null
  createdAt: string
  expiresAt: string
  claimedAt: string | null
  acceptedAt: string | null
  revokedAt: string | null
}

const invitations = ref<Invitation[]>([])
const invitationsPending = ref(false)
const invitationsError = ref('')

const inviteEmail = ref('')
const invitePending = ref(false)
const inviteError = ref('')

const rowPendingFor = ref<Record<string, boolean>>({})
const rowError = ref<Record<string, string>>({})

async function loadInvitations() {
  if (!worldId.value) return

  invitationsPending.value = true
  invitationsError.value = ''

  try {
    const response = await $fetch<{ invitations: Invitation[] }>(`/api/worlds/${worldId.value}/invitations`)
    invitations.value = response.invitations || []
  } catch (error: any) {
    invitations.value = []
    invitationsError.value = error?.data?.statusMessage || error?.data?.message || error?.message || 'Failed to load invitations.'
  } finally {
    invitationsPending.value = false
  }
}

watch(worldId, loadInvitations, { immediate: true })

function formatDate(value: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

const STATUS_LABEL: Record<InvitationStatus, string> = {
  issued: 'Pending',
  claimed: 'Accepting…',
  needs_review: 'Needs Review',
  accepted: 'Accepted',
  revoked: 'Revoked',
  expired: 'Expired'
}

async function sendInvite() {
  inviteError.value = ''

  const email = inviteEmail.value.trim()
  if (!email) {
    inviteError.value = 'Email is required.'
    return
  }

  invitePending.value = true

  try {
    await $fetch(`/api/worlds/${worldId.value}/invitations`, {
      method: 'POST',
      body: { email }
    })
    inviteEmail.value = ''
    await loadInvitations()
  } catch (error: any) {
    // A send failure (502) still means the row was saved -- the list
    // below will show it as Pending, with Resend as the retry path. Never
    // tell the GM to resubmit the same email (that would 409 on the
    // still-active invite).
    inviteError.value = error?.data?.statusMessage || error?.data?.message || error?.message || 'Failed to send invitation.'
    await loadInvitations()
  } finally {
    invitePending.value = false
  }
}

async function resendInvite(invitation: Invitation) {
  rowPendingFor.value = { ...rowPendingFor.value, [invitation.id]: true }
  rowError.value = { ...rowError.value, [invitation.id]: '' }

  try {
    await $fetch(`/api/worlds/${worldId.value}/invitations/${invitation.id}/resend`, {
      method: 'POST'
    })
    await loadInvitations()
  } catch (error: any) {
    rowError.value = {
      ...rowError.value,
      [invitation.id]: error?.data?.statusMessage || error?.data?.message || error?.message || 'Failed to resend invitation.'
    }
  } finally {
    rowPendingFor.value = { ...rowPendingFor.value, [invitation.id]: false }
  }
}

async function revokeInvite(invitation: Invitation) {
  const ok = window.confirm(`Revoke the invitation for ${invitation.email}?`)
  if (!ok) return

  rowPendingFor.value = { ...rowPendingFor.value, [invitation.id]: true }
  rowError.value = { ...rowError.value, [invitation.id]: '' }

  try {
    await $fetch(`/api/worlds/${worldId.value}/invitations/${invitation.id}/revoke`, {
      method: 'POST'
    })
    await loadInvitations()
  } catch (error: any) {
    rowError.value = {
      ...rowError.value,
      [invitation.id]: error?.data?.statusMessage || error?.data?.message || error?.message || 'Failed to revoke invitation.'
    }
  } finally {
    rowPendingFor.value = { ...rowPendingFor.value, [invitation.id]: false }
  }
}

function canResend(invitation: Invitation) {
  return invitation.status === 'issued'
}

function canRevoke(invitation: Invitation) {
  return invitation.status === 'issued' || invitation.status === 'needs_review'
}
</script>

<template>
  <section class="mt-6 grid gap-5">
    <div class="eldra-ornate-panel eldra-frame-corners rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(10,12,14,0.64)] p-5 backdrop-blur">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">
            Player Invitations
          </div>
          <h2 class="mt-2 text-2xl font-semibold text-white">
            Pending Invites
          </h2>
          <p class="mt-2 max-w-2xl text-sm leading-6 text-[#d8ceb8]">
            Invite a new Player by email. Opening the link only previews the
            invite -- it never grants access by itself. A Player sets their
            own password when they accept. Resending invalidates the
            previous link.
          </p>
        </div>

        <button
          type="button"
          class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs font-semibold text-[#fff7df]"
          @click="loadInvitations"
        >
          Refresh
        </button>
      </div>

      <div
        v-if="invitationsPending"
        class="mt-5 rounded-none border border-dashed border-[rgba(201,164,90,0.20)] p-6 text-sm text-[#9f9278]"
      >
        Loading invitations...
      </div>

      <div
        v-else-if="invitationsError"
        class="mt-5 rounded-none border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-200"
      >
        {{ invitationsError }}
      </div>

      <div
        v-else
        class="mt-5 overflow-x-auto"
      >
        <table class="w-full border-collapse text-left text-sm">
          <thead>
            <tr class="border-b border-[rgba(201,164,90,0.24)] text-xs uppercase tracking-[0.2em] text-[#9f9278]">
              <th class="py-2 pr-4 font-semibold">
                Email
              </th>
              <th class="py-2 pr-4 font-semibold">
                Status
              </th>
              <th class="py-2 pr-4 font-semibold">
                Sent
              </th>
              <th class="py-2 pr-4 font-semibold">
                Expires
              </th>
              <th class="py-2 pr-4 font-semibold" />
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="invitation in invitations"
              :key="invitation.id"
              class="border-b border-[rgba(201,164,90,0.12)]"
            >
              <td class="py-3 pr-4 text-[#fff7df]">
                {{ invitation.email }}
              </td>
              <td class="py-3 pr-4">
                <span :class="invitation.status === 'needs_review' ? 'text-amber-300' : 'text-[#d8ceb8]'">
                  {{ STATUS_LABEL[invitation.status] }}
                </span>
                <div
                  v-if="invitation.status === 'needs_review' && invitation.reviewReason"
                  class="mt-1 max-w-sm text-xs text-amber-200/80"
                >
                  {{ invitation.reviewReason }}
                </div>
                <div
                  v-if="invitation.status === 'needs_review'"
                  class="mt-1 max-w-sm text-xs text-amber-200/60"
                >
                  This player may already have a working account and world access -- check before revoking.
                </div>
              </td>
              <td class="py-3 pr-4 text-[#9f9278]">
                {{ formatDate(invitation.createdAt) }}
              </td>
              <td class="py-3 pr-4 text-[#9f9278]">
                {{ formatDate(invitation.expiresAt) }}
              </td>
              <td class="py-3 pr-4 text-right whitespace-nowrap">
                <button
                  v-if="canResend(invitation)"
                  type="button"
                  class="mr-2 rounded-none border border-[rgba(201,164,90,0.24)] px-2 py-1 text-xs font-semibold text-[#fff7df] disabled:opacity-50"
                  :disabled="rowPendingFor[invitation.id]"
                  @click="resendInvite(invitation)"
                >
                  Resend
                </button>
                <button
                  v-if="canRevoke(invitation)"
                  type="button"
                  class="rounded-none border border-red-500/30 px-2 py-1 text-xs font-semibold text-red-200 disabled:opacity-50"
                  :disabled="rowPendingFor[invitation.id]"
                  @click="revokeInvite(invitation)"
                >
                  Revoke
                </button>
              </td>
              <td
                v-if="rowError[invitation.id]"
                colspan="5"
                class="pb-2 text-xs text-red-300"
              >
                {{ rowError[invitation.id] }}
              </td>
            </tr>
            <tr v-if="!invitations.length">
              <td
                colspan="5"
                class="py-6 text-center text-sm text-[#9f9278]"
              >
                No invitations yet.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="eldra-ornate-panel eldra-frame-corners rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(10,12,14,0.64)] p-5 backdrop-blur">
      <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">
        Send Invite
      </div>

      <div class="mt-4 flex flex-wrap items-end gap-3">
        <div class="flex min-w-[260px] flex-col gap-1">
          <label class="text-xs uppercase tracking-[0.2em] text-[#9f9278]">Email</label>
          <input
            v-model="inviteEmail"
            type="email"
            placeholder="player@example.com"
            class="w-full rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(10,12,14,0.8)] px-3 py-2 text-sm text-[#fff7df]"
            :disabled="invitePending"
            @keyup.enter="sendInvite"
          >
        </div>

        <button
          type="button"
          class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs font-semibold text-[#fff7df] disabled:opacity-50"
          :disabled="invitePending"
          @click="sendInvite"
        >
          {{ invitePending ? 'Sending…' : 'Send Invite' }}
        </button>
      </div>

      <p
        v-if="inviteError"
        class="mt-3 text-xs text-red-300"
      >
        {{ inviteError }}
      </p>
    </div>
  </section>
</template>
