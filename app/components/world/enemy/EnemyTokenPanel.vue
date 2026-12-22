<script setup lang="ts">
// One placed enemy for the Owner/GM: its full stat block, this placement's own
// health, and the rolls its actions reliably support. Used by the GM token
// inspector and by the floating stat-block window, so both show the same thing.
//
// Everything here comes from manager-only routes. If one of them refuses (the
// viewer lost access, or the token is gone) the panel drops what it held and
// says so; nothing is kept for a viewer who may no longer see it.
import EnemyStatBlock from '~/components/world/enemy/EnemyStatBlock.vue'
import EnemyHealthPanel from '~/components/world/enemy/EnemyHealthPanel.vue'
import { extractEnemyActionRolls, type EnemyActionRoll } from '~/lib/eldra/enemy-action-rolls'
import type { useWorldRolls } from '~/composables/useWorldRolls'
import type { RollEventRecord } from '~/lib/rolls/types'

const props = defineProps<{
  worldId: string
  mapId: string
  tokenId: string
  tokenName: string
  rolls: ReturnType<typeof useWorldRolls>
}>()

const emit = defineEmits<{ unavailable: [] }>()

type ActionRow = { id?: string, name?: string, text?: string, action_type?: string }
// Loosely typed Directus-shaped record, exactly as the Enemies page treats it.
type StatBlockRecord = { title: string, summary: string, imageUrl: string | null, statblock: Record<string, unknown> | null, actions: ActionRow[], monsterProfile: Record<string, unknown> | null }

const statBlock = ref<StatBlockRecord | null>(null)
const loadError = ref('')
const unavailable = ref(false)

const worldIdRef = toRef(props, 'worldId')
const mapIdRef = toRef(props, 'mapId')
const tokenIdRef = toRef(props, 'tokenId')
const healthState = useEnemyTokenHealth(worldIdRef, mapIdRef, tokenIdRef)

function drop() {
  statBlock.value = null
  healthState.health.value = null
  unavailable.value = true
  emit('unavailable')
}

async function load() {
  loadError.value = ''
  unavailable.value = false
  try {
    const response = await $fetch<{ statBlock: StatBlockRecord }>(`/api/worlds/${props.worldId}/maps/${props.mapId}/tokens/${props.tokenId}/statblock`)
    statBlock.value = response.statBlock
  } catch (raw) {
    const status = (raw as { statusCode?: number })?.statusCode
    if (status === 401 || status === 403 || status === 404) {
      drop()
      return
    }
    loadError.value = 'Could not load this enemy\'s stat block.'
  }
  await healthState.load()
}

watch(() => [props.worldId, props.mapId, props.tokenId], load, { immediate: true })
watch(healthState.unavailable, (gone) => { if (gone) drop() })
// Loses nothing it should not keep: leaving the panel leaves no copy behind.
onBeforeUnmount(() => {
  statBlock.value = null
  healthState.health.value = null
})

// The roll made from THIS panel; the shared roll state also holds rolls made
// from other windows and must not be shown as this enemy's.
const lastRoll = ref<RollEventRecord | null>(null)
// Shown only once the dice animation has played and the roll has reached the
// shared history, so the total never spoils the animation.
const shownRoll = computed(() => lastRoll.value && props.rolls.history.value.some(entry => entry.id === lastRoll.value!.id) ? lastRoll.value : null)
const audience = ref<'private' | 'table'>('private')
const rollNote = ref('')

async function roll(action: ActionRow, entry: EnemyActionRoll) {
  rollNote.value = ''
  try {
    lastRoll.value = await props.rolls.requestRoll({
      sourceType: 'custom',
      expression: entry.expression,
      label: `${props.tokenName} — ${action.name || 'Action'} (${entry.kind})`,
      visibility: audience.value,
      metadata: { source: 'enemy-token-statblock', tokenId: props.tokenId, action: action.name || '' }
    })
  } catch {
    rollNote.value = props.rolls.error.value || 'The roll could not be made.'
  }
}

</script>

<template>
  <div
    class="p-4"
    data-enemy-token-panel
  >
    <p
      v-if="unavailable"
      class="text-sm text-eldra-text-muted"
      role="status"
    >
      This enemy is no longer available to you.
    </p>
    <p
      v-else-if="loadError"
      class="text-sm text-red-300"
      role="alert"
    >
      {{ loadError }}
    </p>
    <p
      v-else-if="!statBlock"
      class="text-sm text-eldra-text-muted"
    >
      Loading…
    </p>

    <EnemyStatBlock
      v-else
      :enemy="statBlock"
    >
      <template #top>
        <EnemyHealthPanel
          v-if="healthState.health.value"
          :health="healthState.health.value"
          :pending="healthState.pending.value"
          :error="healthState.error.value"
          @change="healthState.apply($event)"
        />

        <section
          class="border border-eldra-accent/22 bg-eldra-panel/70 p-3 text-sm"
          aria-label="Rolling"
        >
          <label class="flex items-center gap-2 text-eldra-text-muted">
            <span class="text-xs uppercase tracking-[0.2em]">Rolls are seen by</span>
            <select
              v-model="audience"
              class="h-8 border border-eldra-accent/32 bg-black/30 px-2 text-eldra-text-strong"
              data-enemy-roll-audience
            >
              <option value="private">Only me</option>
              <option value="table">The table</option>
            </select>
          </label>
          <p
            v-if="shownRoll"
            class="mt-2 text-eldra-text-strong"
            role="status"
            data-enemy-last-roll
          >
            {{ shownRoll.label }}: <strong>{{ shownRoll.total }}</strong>
            <span class="text-eldra-text-faint"> ({{ shownRoll.expression }})</span>
          </p>
          <p
            v-if="rollNote"
            class="mt-2 text-red-300"
            role="alert"
          >
            {{ rollNote }}
          </p>
          <p class="mt-2 text-xs text-eldra-text-faint">
            Buttons appear only where the stat block states an attack bonus or damage dice. They roll as you, labelled with this enemy.
          </p>
        </section>
      </template>

      <template #action="{ action }">
        <div
          v-if="extractEnemyActionRolls(action.text).length"
          class="mt-3 flex flex-wrap gap-2"
        >
          <button
            v-for="entry in extractEnemyActionRolls(action.text)"
            :key="entry.kind + entry.expression"
            type="button"
            class="eldra-button h-8 px-3 text-xs disabled:opacity-50"
            :disabled="rolls.pending.value"
            :title="`Roll ${entry.expression}, labelled ${tokenName} — ${action.name}`"
            data-enemy-roll
            @click="roll(action, entry)"
          >
            {{ entry.label }}
          </button>
        </div>
      </template>
    </EnemyStatBlock>
  </div>
</template>
