<script setup lang="ts">
// The encounter roster: a compact tracker of who is in an encounter, their
// initiative, whose turn it is and which round it is. It is a TRACKER, not
// combat automation: turn order never restricts movement or any other action.
//
// Presentation only. Every read and write goes through `tracker`
// (useEncounterTracker.ts) and from there to the encounter routes, which do
// all authorization. Hidden combatants never reach a Player's view (the
// server filters them), so there is nothing to hide here -- and nothing a
// Player client could reveal.
//
// Used inside a floating window (FloatingWindowHost) AND by the encounter
// pages, so there is one roster implementation, not two.
import type { EncounterTracker } from '~/composables/useEncounterTracker'
import type { EncounterCombatantView } from '~/lib/encounters/view-types'

const props = defineProps<{
  tracker: EncounterTracker
  // The map the page is showing. The encounter belongs to ONE map; Locate and
  // "Add selected token" are only offered when they match.
  mapId: string
  selectedTokenId?: string
}>()

const emit = defineEmits<{
  'select-token': [tokenId: string]
  'locate-token': [tokenId: string]
  'open-sheet': [characterId: string, name: string]
  'open-statblock': [tokenId: string, name: string]
}>()

const t = props.tracker
const view = computed(() => t.view.value)
const manage = computed(() => view.value?.canManage === true)
const sameMap = computed(() => Boolean(view.value?.mapId) && view.value?.mapId === props.mapId)

onMounted(() => t.attach())
onBeforeUnmount(() => t.detach())

// ---- Status ---------------------------------------------------------------
const STATUS_LABEL: Record<string, string> = { preparing: 'Preparing', running: 'Running', paused: 'Paused', ended: 'Ended' }
const statusText = computed(() => {
  const v = view.value
  if (!v) return ''
  return v.status === 'preparing' ? 'Preparing' : `${STATUS_LABEL[v.status]} · Round ${v.round}`
})

// ---- Create ---------------------------------------------------------------
const newTitle = ref('')
const creating = ref(false)
async function createEncounter() {
  const title = newTitle.value.trim()
  if (!title || !props.mapId) return
  if (await t.create(title, props.mapId)) {
    newTitle.value = ''
    creating.value = false
  }
}

// ---- Roster ---------------------------------------------------------------
const orderedIds = computed(() => view.value?.turnOrder.map(c => c.combatantId) ?? [])
function indexOf(row: EncounterCombatantView) { return orderedIds.value.indexOf(row.combatantId) }
function move(row: EncounterCombatantView, delta: number) {
  const at = indexOf(row)
  if (at < 0) return
  void t.command({ type: 'move', combatantId: row.combatantId, toIndex: at + delta }, 'Reorder')
}

const draftInitiative = reactive<Record<string, string>>({})
function commitInitiative(row: EncounterCombatantView) {
  const raw = (draftInitiative[row.combatantId] ?? '').trim()
  Reflect.deleteProperty(draftInitiative, row.combatantId)
  if (raw === '') return
  const value = Number(raw)
  if (!Number.isFinite(value)) return
  if (value === row.initiative) return
  void t.command({ type: 'set-initiative', combatantId: row.combatantId, initiative: value }, 'Set initiative')
}

const rollAudience = ref<'private' | 'table'>('private')
const rollingAvailable = computed(() => view.value?.rollingAvailable === true)
const canRoll = (row: EncounterCombatantView) => rollingAvailable.value && (manage.value || row.canSubmitInitiative)

// Other encounters of this World that are live right now (GM only: the list
// only carries this for managers).
const otherLive = computed(() => t.summaries.value.filter((item) => (item.status === 'running' || item.status === 'paused') && item.id !== t.selectedId.value))
const selectedSummary = computed(() => t.summaries.value.find((item) => item.id === t.selectedId.value))
const legacyBlocked = computed(() => manage.value && selectedSummary.value?.legacy === true && otherLive.value.length > 0)
const liveElsewhere = computed(() => manage.value && !legacyBlocked.value && (view.value?.status === 'preparing' || view.value?.status === 'ended') && otherLive.value.length > 0)
const canEnter = (row: EncounterCombatantView) => manage.value || row.canSubmitInitiative

// ---- Party / publish --------------------------------------------------------
const partyKey = ref('')
watch(() => t.parties.value, (list) => { if (!list.find(p => p.key === partyKey.value)) partyKey.value = list[0]?.key ?? '' }, { immediate: true })
watch(manage, (is) => { if (is) void t.loadParties() }, { immediate: true })

const publicTitle = ref('')
watch(view, (v) => { if (v && !publicTitle.value) publicTitle.value = v.publicTitle ?? v.gmTitle ?? v.title }, { immediate: true })

const selectedTokenAddable = computed(() => manage.value && sameMap.value && Boolean(props.selectedTokenId) && view.value?.status !== 'ended')

// Keyboard: Enter selects the row's token; Alt+Up / Alt+Down reorder (the
// buttons do the same for touch and pointer users).
function onRowKey(event: KeyboardEvent, row: EncounterCombatantView) {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter' && row.tokenId) { emit('select-token', row.tokenId); event.preventDefault() }
  if (manage.value && event.altKey && event.key === 'ArrowUp') { move(row, -1); event.preventDefault() }
  if (manage.value && event.altKey && event.key === 'ArrowDown') { move(row, 1); event.preventDefault() }
}

// Drag to reorder (secondary to the buttons).
const dragging = ref('')
function onDrop(target: EncounterCombatantView) {
  const id = dragging.value
  dragging.value = ''
  const to = indexOf(target)
  if (id && to >= 0 && id !== target.combatantId) void t.command({ type: 'move', combatantId: id, toIndex: to }, 'Reorder')
}

function clickRow(row: EncounterCombatantView) {
  if (row.tokenId) emit('select-token', row.tokenId)
}
function openRow(row: EncounterCombatantView) {
  if (row.kind === 'enemy') emit('open-statblock', row.tokenId, row.name)
  else emit('open-sheet', row.characterId, row.name)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2 text-sm text-eldra-text" data-testid="encounter-roster">
    <!-- Encounter picker + create ---------------------------------------- -->
    <div class="flex flex-wrap items-center gap-2">
      <select
        class="min-h-9 min-w-0 flex-1 rounded-none border border-eldra-accent/24 bg-eldra-panel px-2"
        :value="t.selectedId.value"
        aria-label="Encounter"
        @change="t.select(($event.target as HTMLSelectElement).value)"
      >
        <option value="">
          {{ t.summaries.value.length ? 'Choose an encounter…' : 'No encounters' }}
        </option>
        <option v-for="item in t.summaries.value" :key="item.id" :value="item.id">
          {{ item.title }} — {{ STATUS_LABEL[item.status] }}{{ item.published ? '' : ' (GM only)' }}
        </option>
      </select>
      <button
        v-if="t.canManage.value"
        type="button"
        class="eldra-button min-h-9 rounded-none px-3 font-semibold"
        data-testid="encounter-new"
        @click="creating = !creating"
      >
        New
      </button>
    </div>

    <form v-if="creating && t.canManage.value" class="flex gap-2" @submit.prevent="createEncounter">
      <input
        v-model="newTitle"
        type="text"
        maxlength="120"
        placeholder="Encounter name (only you see it until shown)"
        aria-label="New encounter name"
        class="min-h-9 min-w-0 flex-1 rounded-none border border-eldra-accent/24 bg-eldra-panel px-2"
      >
      <button type="submit" class="eldra-button min-h-9 rounded-none px-3 font-semibold" :disabled="t.pending.value || !newTitle.trim() || !mapId">
        Create
      </button>
    </form>

    <p v-if="t.notice.value" class="text-eldra-text-muted" role="status">
      {{ t.notice.value }}
    </p>
    <div v-if="t.error.value" class="border border-red-500/30 bg-red-500/10 p-2 text-red-200" role="alert" data-testid="encounter-error">
      {{ t.error.value }}
      <button v-if="t.retryable.value" type="button" class="ml-2 underline" @click="t.retry()">
        Retry
      </button>
    </div>

    <template v-if="view">
      <p v-if="legacyBlocked" class="border border-amber-500/30 bg-amber-500/10 p-2 text-amber-100" role="alert" data-testid="encounter-legacy-conflict">
        This encounter and {{ otherLive.length }} other{{ otherLive.length === 1 ? '' : 's' }} ({{ otherLive.map((item) => item.title).join(', ') }}) are running from before the tracker update. Nothing was ended or changed for you. Only End is available here until you end the ones you do not want to keep.
      </p>
      <p v-else-if="liveElsewhere" class="border border-amber-500/30 bg-amber-500/10 p-2 text-amber-100" role="status" data-testid="encounter-live-elsewhere">
        Another encounter is running ({{ otherLive.map((item) => item.title).join(', ') }}). End it before starting or reopening this one.
      </p>
      <!-- Header: status + turn controls ------------------------------------ -->
      <div class="flex flex-wrap items-center gap-2 border-y border-eldra-accent/24 py-2">
        <span class="font-semibold text-eldra-text-strong" data-testid="encounter-status">{{ statusText }}</span>
        <span v-if="view.turnNote === 'gm-resolving'" class="text-eldra-text-muted" data-testid="encounter-turn-note">GM resolving actions</span>
        <span v-if="!view.published && manage" class="text-xs uppercase tracking-wide text-eldra-text-faint">GM only</span>

        <div v-if="manage" class="ml-auto flex flex-wrap gap-1">
          <button v-if="view.status === 'preparing'" type="button" class="eldra-button min-h-9 rounded-none px-3 font-semibold" data-testid="encounter-start" :disabled="t.pending.value" @click="t.command({ type: 'start' }, 'Start')">
            Start
          </button>
          <template v-if="view.status === 'running' || view.status === 'paused'">
            <button type="button" class="eldra-button min-h-9 rounded-none px-2" data-testid="encounter-previous" :disabled="t.pending.value || view.status !== 'running'" @click="t.command({ type: 'previous' }, 'Previous')">
              Previous
            </button>
            <button type="button" class="eldra-button min-h-9 rounded-none px-3 font-semibold" data-testid="encounter-next" :disabled="t.pending.value || view.status !== 'running'" @click="t.command({ type: 'advance' }, 'Next turn')">
              Next turn
            </button>
            <button v-if="view.status === 'running'" type="button" class="eldra-button min-h-9 rounded-none px-2" data-testid="encounter-pause" :disabled="t.pending.value" @click="t.command({ type: 'pause' }, 'Pause')">
              Pause
            </button>
            <button v-else type="button" class="eldra-button min-h-9 rounded-none px-2" data-testid="encounter-resume" :disabled="t.pending.value" @click="t.command({ type: 'resume' }, 'Resume')">
              Resume
            </button>
          </template>
          <button v-if="view.status !== 'ended'" type="button" class="min-h-9 rounded-none border border-red-500/30 bg-red-500/10 px-2 text-red-200" data-testid="encounter-end" :disabled="t.pending.value" @click="t.command({ type: 'end' }, 'End')">
            End
          </button>
          <button v-else type="button" class="eldra-button min-h-9 rounded-none px-2" data-testid="encounter-reopen" :disabled="t.pending.value" @click="t.command({ type: 'reopen' }, 'Reopen')">
            Reopen
          </button>
        </div>
      </div>

      <!-- Manager: add + publish -------------------------------------------- -->
      <div v-if="manage && view.status !== 'ended'" class="flex flex-wrap items-center gap-2" data-testid="encounter-add-bar">
        <button type="button" class="eldra-button min-h-9 rounded-none px-2" :disabled="t.pending.value || !selectedTokenAddable" :title="selectedTokenAddable ? 'Add the selected token' : 'Select a token on this encounter\'s map first'" data-testid="encounter-add-selected" @click="t.command({ type: 'add-token', tokenId: selectedTokenId }, 'Add')">
          Add selected token
        </button>
        <template v-if="t.parties.value.length">
          <select v-model="partyKey" class="min-h-9 rounded-none border border-eldra-accent/24 bg-eldra-panel px-2" aria-label="Party">
            <option v-for="party in t.parties.value" :key="party.key" :value="party.key">
              {{ party.label }}
            </option>
          </select>
          <button type="button" class="eldra-button min-h-9 rounded-none px-2" :disabled="t.pending.value || !partyKey" data-testid="encounter-add-party" @click="t.command({ type: 'add-party', partyKey }, 'Add party')">
            Add party
          </button>
        </template>
        <button type="button" class="eldra-button min-h-9 rounded-none px-2" :disabled="t.pending.value" title="Reorder everyone by initiative (a deliberate action; nothing else reorders on its own)" data-testid="encounter-sort" @click="t.command({ type: 'sort' }, 'Sort')">
          Sort by initiative
        </button>
      </div>
      <p v-if="manage && !selectedTokenAddable && view.status !== 'ended'" class="text-xs text-eldra-text-faint">
        To add an enemy or token: right-click it on the map → Add to Encounter.
        <template v-if="!sameMap">
          (Open this encounter's map to add or locate tokens.)
        </template>
      </p>

      <p v-if="!rollingAvailable && view.status !== 'ended'" class="text-xs text-eldra-text-muted" data-testid="encounter-no-rolling">
        This World's rules do not define initiative, so rolling is unavailable. Enter initiative by hand.
      </p>
      <!-- Roll audience ------------------------------------------------------ -->
      <label v-if="manage && rollingAvailable" class="flex items-center gap-2 text-xs text-eldra-text-muted">
        Roll audience
        <select v-model="rollAudience" class="min-h-8 rounded-none border border-eldra-accent/24 bg-eldra-panel px-2" aria-label="Roll audience">
          <option value="private">Private</option>
          <option value="table">Table</option>
        </select>
        <span>(a hidden enemy always rolls Private)</span>
      </label>

      <!-- Turn order ---------------------------------------------------------- -->
      <ol class="min-h-0 flex-1 space-y-1 overflow-y-auto" aria-label="Turn order" data-testid="encounter-order">
        <li
          v-for="(row, position) in view.turnOrder"
          :key="row.combatantId"
          :tabindex="0"
          :draggable="manage"
          :aria-current="row.isCurrentTurn ? 'step' : undefined"
          class="flex items-center gap-2 border p-1.5 outline-none focus-visible:ring-1 focus-visible:ring-eldra-accent"
          :class="row.isCurrentTurn ? 'border-eldra-accent bg-eldra-accent/12' : 'border-eldra-accent/24'"
          data-testid="encounter-row"
          :data-combatant="row.combatantId"
          @click="clickRow(row)"
          @keydown="onRowKey($event, row)"
          @dragstart="dragging = row.combatantId"
          @dragover.prevent
          @drop.prevent="onDrop(row)"
        >
          <span class="w-5 text-center tabular-nums text-eldra-text-faint">{{ position + 1 }}</span>
          <img v-if="row.portraitUrl" :src="row.portraitUrl" alt="" class="size-8 shrink-0 rounded-full object-cover">
          <span v-else class="size-8 shrink-0 rounded-full border border-eldra-accent/24" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            <span class="block truncate font-semibold text-eldra-text-strong">{{ row.name }}</span>
            <span class="block text-xs text-eldra-text-faint">
              <template v-if="row.hidden">Hidden from players · </template>
              <template v-if="row.removedFromMap">Removed from map · </template>
              <template v-if="row.sourceMissing">Character deleted · </template>
              <template v-if="row.isCurrentTurn">Acting now</template>
            </span>
            <span v-if="row.conditions.length" class="flex flex-wrap gap-1">
              <span v-for="condition in row.conditions" :key="condition.id" class="border border-eldra-accent/24 px-1 text-xs">{{ condition.label }}</span>
            </span>
          </span>

          <input
            v-if="canEnter(row) && manage"
            :value="draftInitiative[row.combatantId] ?? row.initiative ?? ''"
            type="number"
            inputmode="numeric"
            class="min-h-8 w-14 rounded-none border border-eldra-accent/24 bg-eldra-panel px-1 text-center tabular-nums"
            :aria-label="`Initiative for ${row.name}`"
            @click.stop
            @input="draftInitiative[row.combatantId] = ($event.target as HTMLInputElement).value"
            @keydown.enter.stop.prevent="commitInitiative(row)"
            @blur="commitInitiative(row)"
          >
          <span v-else class="w-10 text-center tabular-nums font-semibold" :title="row.initiativeFromRoll ? 'Rolled' : undefined">{{ row.initiative }}</span>

          <div class="flex shrink-0 items-center" @click.stop>
            <template v-if="manage">
              <button type="button" class="size-8" :disabled="t.pending.value || position === 0" :aria-label="`Move ${row.name} up`" @click="move(row, -1)">▲</button>
              <button type="button" class="size-8" :disabled="t.pending.value || position === view.turnOrder.length - 1" :aria-label="`Move ${row.name} down`" @click="move(row, 1)">▼</button>
            </template>
            <button v-if="row.locatable && sameMap" type="button" class="min-h-8 px-1.5 text-xs" :aria-label="`Locate ${row.name}`" @click="emit('locate-token', row.tokenId)">Locate</button>
            <button v-else-if="manage || !row.locatable" type="button" class="min-h-8 px-1.5 text-xs text-eldra-text-faint" disabled :title="row.locatable ? 'Open the encounter map to locate' : 'Not on the map'">Locate</button>
            <button v-if="row.canOpenSheet || row.canOpenStatBlock" type="button" class="min-h-8 px-1.5 text-xs" :aria-label="`Open ${row.name}`" @click="openRow(row)">{{ row.kind === 'enemy' ? 'Stat block' : 'Sheet' }}</button>
            <button v-if="manage" type="button" class="size-8 text-red-200" :disabled="t.pending.value" :aria-label="`Remove ${row.name} from the encounter`" title="Remove from encounter (keeps the character and token)" @click="t.command({ type: 'remove', combatantId: row.combatantId }, 'Remove')">✕</button>
          </div>
        </li>
        <li v-if="!view.turnOrder.length" class="p-2 text-eldra-text-muted">
          No one has an initiative yet.
        </li>
      </ol>

      <!-- Needs initiative ---------------------------------------------------- -->
      <section v-if="view.unset.length" aria-label="Needs initiative" data-testid="encounter-unset">
        <h3 class="mb-1 text-xs uppercase tracking-[0.18em] text-eldra-text-faint">
          Needs initiative
        </h3>
        <ul class="space-y-1">
          <li v-for="row in view.unset" :key="row.combatantId" class="flex items-center gap-2 border border-eldra-accent/24 p-1.5" data-testid="encounter-unset-row" :data-combatant="row.combatantId" @click="clickRow(row)">
            <img v-if="row.portraitUrl" :src="row.portraitUrl" alt="" class="size-8 shrink-0 rounded-full object-cover">
            <span v-else class="size-8 shrink-0 rounded-full border border-eldra-accent/24" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate font-semibold text-eldra-text-strong">
              {{ row.name }}
              <span v-if="row.hidden" class="text-xs font-normal text-eldra-text-faint">(hidden)</span>
              <span v-if="row.removedFromMap" class="text-xs font-normal text-eldra-text-faint">(removed from map)</span>
              <span v-if="row.sourceMissing" class="text-xs font-normal text-eldra-text-faint">(character deleted)</span>
            </span>
            <template v-if="canEnter(row)">
              <input
                :value="draftInitiative[row.combatantId] ?? ''"
                type="number"
                inputmode="numeric"
                placeholder="—"
                class="min-h-8 w-14 rounded-none border border-eldra-accent/24 bg-eldra-panel px-1 text-center tabular-nums"
                :aria-label="`Initiative for ${row.name}`"
                @click.stop
                @input="draftInitiative[row.combatantId] = ($event.target as HTMLInputElement).value"
                @keydown.enter.stop.prevent="commitInitiative(row)"
                @blur="commitInitiative(row)"
              >
              <button v-if="canRoll(row)" type="button" class="eldra-button min-h-8 rounded-none px-2" :disabled="t.pending.value" :aria-label="`Roll initiative for ${row.name}`" data-testid="encounter-roll" @click.stop="t.rollInitiative(row.combatantId, manage ? rollAudience : 'private')">
                Roll
              </button>
            </template>
            <div class="flex shrink-0 items-center" @click.stop>
              <button v-if="row.locatable && sameMap" type="button" class="min-h-8 px-1.5 text-xs" @click="emit('locate-token', row.tokenId)">Locate</button>
              <button v-if="row.canOpenSheet || row.canOpenStatBlock" type="button" class="min-h-8 px-1.5 text-xs" @click="openRow(row)">{{ row.kind === 'enemy' ? 'Stat block' : 'Sheet' }}</button>
              <button v-if="manage" type="button" class="size-8 text-red-200" :disabled="t.pending.value" :aria-label="`Remove ${row.name} from the encounter`" @click="t.command({ type: 'remove', combatantId: row.combatantId }, 'Remove')">✕</button>
            </div>
          </li>
        </ul>
      </section>

      <p v-if="t.lastRoll.value" class="text-xs text-eldra-text-muted" role="status">
        Rolled {{ t.lastRoll.value.total }} ({{ t.lastRoll.value.visibility === 'table' ? 'Table' : 'Private' }}).
      </p>

      <!-- Show to players ----------------------------------------------------- -->
      <div v-if="manage && view.published" class="border-t border-eldra-accent/24 pt-2">
        <button type="button" class="min-h-9 rounded-none border border-eldra-accent/24 px-3" data-testid="encounter-bring-players" @click="t.requestBring()">
          Bring Players to Map…
        </button>
      </div>

      <details v-if="manage" class="border-t border-eldra-accent/24 pt-2" data-testid="encounter-publish">
        <summary class="cursor-pointer text-eldra-text-muted">
          {{ view.published ? 'Shown to players' : 'Show to players' }}
        </summary>
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <input v-model="publicTitle" type="text" maxlength="120" aria-label="Public title" placeholder="Public title players will see" class="min-h-9 min-w-0 flex-1 rounded-none border border-eldra-accent/24 bg-eldra-panel px-2">
          <button type="button" class="eldra-button min-h-9 rounded-none px-3 font-semibold" :disabled="t.pending.value || !publicTitle.trim()" data-testid="encounter-publish-button" @click="t.command({ type: 'publish', publicTitle }, 'Show to players')">
            {{ view.published ? 'Update title' : 'Show to players' }}
          </button>
          <button v-if="view.published" type="button" class="min-h-9 rounded-none border border-eldra-accent/24 px-3" :disabled="t.pending.value" data-testid="encounter-unpublish" @click="t.command({ type: 'unpublish' }, 'Hide')">
            Hide from players
          </button>
        </div>
        <p class="mt-1 text-xs text-eldra-text-faint">
          Starting an encounter never shows it to players. The title above is the only name they see.
        </p>
      </details>
    </template>
    <p v-else-if="!t.selectedId.value && !t.error.value" class="p-2 text-eldra-text-muted">
      {{ t.canManage.value ? 'Choose an encounter, or create one.' : 'No encounter is being shown right now.' }}
    </p>
  </div>
</template>
