<script setup lang="ts">
// Game Admin Members tab -- shareable Player invite links (link / QR joining).
// Sibling to AdminInvitationsPanel.vue (email invites, unchanged). No SMTP:
// the GM copies a link or shows a QR. The raw link is returned ONCE by the
// server (only its hash is stored), so it is shown here at creation and can
// never be re-displayed -- a lost link is revoked and replaced.
//
// The QR is generated locally in the browser from the same URL
// (qrcode-generator); the URL is never sent to any third-party service.
import qrcode from 'qrcode-generator'

const props = defineProps<{ worldId: string | number }>()
const worldId = computed(() => String(props.worldId || ''))

type LinkState = 'active' | 'revoked' | 'expired' | 'exhausted'
type InviteLink = {
  id: string
  campaignId: string | null
  partyId: string | null
  state: LinkState
  maxUses: number
  acceptedCount: number
  createdAt: string
  expiresAt: string
}
type Campaign = { id: string; name: string; status: string }
type Party = { id: string; name: string; status: string }

const links = ref<InviteLink[]>([])
const campaigns = ref<Campaign[]>([])
const parties = ref<Party[]>([])
const loadError = ref('')
const createError = ref('')
const creating = ref(false)
const rowError = ref<Record<string, string>>({})

const campaignId = ref('')
const partyId = ref('')
const maxUses = ref(8)
const expiresInDays = ref(7)

const created = ref<{ url: string; matrix: boolean[][]; size: number; path: string } | null>(null)
const copied = ref(false)

const USE_OPTIONS = [
  { value: 1, label: 'Single use (one Player)' },
  { value: 4, label: '4 Players' },
  { value: 8, label: '8 Players (default)' },
  { value: 12, label: '12 Players' },
  { value: 20, label: '20 Players' }
]
const EXPIRY_OPTIONS = [
  { value: 1, label: '1 day' },
  { value: 3, label: '3 days' },
  { value: 7, label: '7 days (default)' },
  { value: 14, label: '14 days' },
  { value: 30, label: '30 days' }
]

function message(error: unknown, fallback: string) {
  const e = error as { data?: { statusMessage?: string; message?: string }; message?: string } | null
  return e?.data?.statusMessage || e?.data?.message || e?.message || fallback
}

async function load() {
  if (!worldId.value) return
  loadError.value = ''
  try {
    const [linkRes, campaignRes] = await Promise.all([
      $fetch<{ links: InviteLink[] }>(`/api/worlds/${worldId.value}/invite-links`),
      $fetch<{ campaigns: Campaign[] }>(`/api/worlds/${worldId.value}/campaigns`).catch(() => ({ campaigns: [] as Campaign[] }))
    ])
    links.value = linkRes.links || []
    campaigns.value = (campaignRes.campaigns || []).filter(campaign => campaign.status !== 'archived')
  } catch (error) {
    links.value = []
    loadError.value = message(error, 'Failed to load invite links.')
  }
}
watch(worldId, load, { immediate: true })

watch(campaignId, async (id) => {
  partyId.value = ''
  parties.value = []
  if (!id) return
  try {
    const res = await $fetch<{ parties: Party[] }>(`/api/worlds/${worldId.value}/campaigns/${id}`)
    parties.value = (res.parties || []).filter(party => party.status !== 'archived')
  } catch {
    parties.value = []
  }
})

function buildQr(url: string) {
  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  const count = qr.getModuleCount()
  const matrix = Array.from({ length: count }, (_, row) => Array.from({ length: count }, (_, col) => qr.isDark(row, col)))
  // One <path> of unit squares, with a 4-module quiet zone. Rendered by the
  // template (no v-html) and reused verbatim for the SVG download.
  const margin = 4
  const path = matrix
    .flatMap((row, r) => row.map((dark, c) => (dark ? `M${c + margin} ${r + margin}h1v1h-1z` : '')))
    .join('')
  return { matrix, size: count + margin * 2, path }
}

async function createLink() {
  createError.value = ''
  creating.value = true
  copied.value = false
  try {
    const res = await $fetch<{ url: string }>(`/api/worlds/${worldId.value}/invite-links`, {
      method: 'POST',
      body: {
        campaignId: campaignId.value || null,
        partyId: partyId.value || null,
        maxUses: maxUses.value,
        expiresInDays: expiresInDays.value
      }
    })
    created.value = { url: res.url, ...buildQr(res.url) }
    await load()
  } catch (error) {
    createError.value = message(error, 'Failed to create the invite link.')
  } finally {
    creating.value = false
  }
}

async function copyLink() {
  if (!created.value) return
  try {
    await navigator.clipboard.writeText(created.value.url)
    copied.value = true
  } catch {
    copied.value = false
  }
}

function download(filename: string, blob: Blob) {
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.click()
  URL.revokeObjectURL(href)
}

function downloadSvg() {
  if (!created.value) return
  const { size, path } = created.value
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
  download('eldra-invite-qr.svg', new Blob([svg], { type: 'image/svg+xml' }))
}

function downloadPng() {
  if (!created.value) return
  const { matrix } = created.value
  const scale = 10
  const margin = 4
  const size = (matrix.length + margin * 2) * scale
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, size, size)
  ctx.fillStyle = '#000000'
  matrix.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale)
  }))
  canvas.toBlob((blob) => { if (blob) download('eldra-invite-qr.png', blob) }, 'image/png')
}

async function revoke(link: InviteLink) {
  const ok = window.confirm(
    'Revoke this invite link? Nobody new will be able to join with it. People who already joined keep their access — to remove someone, use Members.'
  )
  if (!ok) return
  rowError.value = { ...rowError.value, [link.id]: '' }
  try {
    await $fetch(`/api/worlds/${worldId.value}/invite-links/${link.id}/revoke`, { method: 'POST' })
    await load()
  } catch (error) {
    rowError.value = { ...rowError.value, [link.id]: message(error, 'Failed to revoke.') }
  }
}

function destinationLabel(link: InviteLink) {
  if (!link.campaignId) return 'World only'
  const campaign = campaigns.value.find(item => item.id === link.campaignId)
  return link.partyId ? `${campaign?.name ?? 'Campaign'} › Party` : (campaign?.name ?? 'Campaign')
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

const STATE_LABEL: Record<LinkState, string> = { active: 'Open', revoked: 'Revoked', expired: 'Expired', exhausted: 'Full' }

const fieldClass = 'w-full rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(10,12,14,0.8)] px-3 py-2 text-sm text-[#fff7df]'
</script>

<template>
  <section
    class="eldra-ornate-panel eldra-frame-corners rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(10,12,14,0.64)] p-5 backdrop-blur"
    data-testid="invite-links-panel"
  >
    <div class="text-xs uppercase tracking-[0.3em] text-[#9f9278]">
      Player Invitations
    </div>
    <h2 class="mt-2 text-2xl font-semibold text-white">
      Invite Link &amp; QR
    </h2>
    <p class="mt-2 max-w-2xl text-sm leading-6 text-[#d8ceb8]">
      Share a link or show a QR code — no email needed. Opening it only previews the invite;
      each Player signs in or creates their own account and confirms before joining as a Player.
      The link is shown once, right after you create it.
    </p>

    <p
      v-if="loadError"
      class="mt-4 text-sm text-red-300"
    >
      {{ loadError }}
    </p>

    <div class="mt-5 grid gap-3 sm:grid-cols-2">
      <label class="flex flex-col gap-1">
        <span class="text-xs uppercase tracking-[0.2em] text-[#9f9278]">Campaign (optional)</span>
        <select
          v-model="campaignId"
          :class="fieldClass"
          data-testid="invite-link-campaign"
        >
          <option value="">World only</option>
          <option
            v-for="campaign in campaigns"
            :key="campaign.id"
            :value="campaign.id"
          >{{ campaign.name }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-xs uppercase tracking-[0.2em] text-[#9f9278]">Party (optional)</span>
        <select
          v-model="partyId"
          :class="fieldClass"
          :disabled="!campaignId"
          data-testid="invite-link-party"
        >
          <option value="">No Party</option>
          <option
            v-for="party in parties"
            :key="party.id"
            :value="party.id"
          >{{ party.name }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-xs uppercase tracking-[0.2em] text-[#9f9278]">Who can join</span>
        <select
          v-model.number="maxUses"
          :class="fieldClass"
          data-testid="invite-link-uses"
        >
          <option
            v-for="option in USE_OPTIONS"
            :key="option.value"
            :value="option.value"
          >{{ option.label }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-xs uppercase tracking-[0.2em] text-[#9f9278]">Expires after</span>
        <select
          v-model.number="expiresInDays"
          :class="fieldClass"
        >
          <option
            v-for="option in EXPIRY_OPTIONS"
            :key="option.value"
            :value="option.value"
          >{{ option.label }}</option>
        </select>
      </label>
    </div>

    <button
      type="button"
      class="mt-4 rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs font-semibold text-[#fff7df] disabled:opacity-50"
      :disabled="creating"
      data-testid="invite-link-create"
      @click="createLink"
    >
      {{ creating ? 'Creating…' : 'Create invite link' }}
    </button>
    <p
      v-if="createError"
      class="mt-3 text-xs text-red-300"
    >
      {{ createError }}
    </p>

    <div
      v-if="created"
      class="mt-5 grid gap-4 border border-[rgba(201,164,90,0.24)] p-4 sm:grid-cols-[1fr_auto]"
      data-testid="invite-link-created"
    >
      <div class="min-w-0">
        <div class="text-xs uppercase tracking-[0.2em] text-[#9f9278]">
          Your link — copy it now, it won't be shown again
        </div>
        <input
          :value="created.url"
          readonly
          :class="[fieldClass, 'mt-2']"
          data-testid="invite-link-url"
          @focus="($event.target as HTMLInputElement).select()"
        >
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs font-semibold text-[#fff7df]"
            data-testid="invite-link-copy"
            @click="copyLink"
          >
            {{ copied ? 'Copied' : 'Copy link' }}
          </button>
          <button
            type="button"
            class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs font-semibold text-[#fff7df]"
            @click="downloadPng"
          >
            Download QR (PNG)
          </button>
          <button
            type="button"
            class="rounded-none border border-[rgba(201,164,90,0.24)] px-3 py-2 text-xs font-semibold text-[#fff7df]"
            @click="downloadSvg"
          >
            Download QR (SVG)
          </button>
        </div>
      </div>
      <svg
        class="h-44 w-44 bg-white"
        :viewBox="`0 0 ${created.size} ${created.size}`"
        shape-rendering="crispEdges"
        role="img"
        aria-label="QR code for the invite link"
        data-testid="invite-link-qr"
      >
        <path
          :d="created.path"
          fill="#000"
        />
      </svg>
    </div>

    <div class="mt-6 overflow-x-auto">
      <table class="w-full border-collapse text-left text-sm">
        <thead>
          <tr class="border-b border-[rgba(201,164,90,0.24)] text-xs uppercase tracking-[0.2em] text-[#9f9278]">
            <th class="py-2 pr-4 font-semibold">Destination</th>
            <th class="py-2 pr-4 font-semibold">Status</th>
            <th class="py-2 pr-4 font-semibold">Joined</th>
            <th class="py-2 pr-4 font-semibold">Expires</th>
            <th class="py-2 pr-4" />
          </tr>
        </thead>
        <tbody>
          <template
            v-for="link in links"
            :key="link.id"
          >
            <tr class="border-b border-[rgba(201,164,90,0.12)]">
              <td class="py-3 pr-4 text-[#fff7df]">{{ destinationLabel(link) }}</td>
              <td class="py-3 pr-4 text-[#d8ceb8]">{{ STATE_LABEL[link.state] }}</td>
              <td class="py-3 pr-4 text-[#d8ceb8]">{{ link.acceptedCount }} / {{ link.maxUses }}</td>
              <td class="py-3 pr-4 text-[#9f9278]">{{ formatDate(link.expiresAt) }}</td>
              <td class="py-3 pr-4 text-right whitespace-nowrap">
                <button
                  v-if="link.state === 'active'"
                  type="button"
                  class="rounded-none border border-red-500/30 px-2 py-1 text-xs font-semibold text-red-200"
                  @click="revoke(link)"
                >
                  Revoke link
                </button>
              </td>
            </tr>
            <tr v-if="rowError[link.id]">
              <td
                colspan="5"
                class="pb-2 text-xs text-red-300"
              >
                {{ rowError[link.id] }}
              </td>
            </tr>
          </template>
          <tr v-if="!links.length">
            <td
              colspan="5"
              class="py-6 text-center text-sm text-[#9f9278]"
            >
              No invite links yet.
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
