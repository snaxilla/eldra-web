<script setup lang="ts">
// Read-only character quick reference for the Map inspector. Renders what the
// server projected (app/lib/characters/map-summary.ts); it computes nothing,
// edits nothing and rolls nothing. Mount it keyed by character id so a late
// response for a previous selection can never reach this one.
import type { CharacterMapSummaryStatus } from '~/composables/useCharacterMapSummary'

const props = defineProps<{
  worldId: string
  characterId: string
  // Conditions from the encounter the table already has open (the same
  // per-viewer view the roster shows). null = no encounter data to show.
  conditions?: Array<{ id: string; label: string; duration: number | null }> | null
}>()

const emit = defineEmits<{ status: [value: CharacterMapSummaryStatus] }>()

const { status, summary, refreshFailed, retry } = useCharacterMapSummary(
  toRef(props, 'worldId'),
  toRef(props, 'characterId')
)
watch(status, (value) => emit('status', value), { immediate: true })

const identityLine = computed(() => {
  const identity = summary.value?.identity
  if (!identity) return ''
  const level = identity.level !== null ? `Level ${identity.level}` : ''
  const klass = [identity.className, identity.subclassName ? `(${identity.subclassName})` : ''].filter(Boolean).join(' ')
  return [[level, klass].filter(Boolean).join(' '), identity.speciesName].filter(Boolean).join(' · ')
})

const hp = computed(() => summary.value?.health ?? null)
const hpFraction = computed(() => {
  const value = hp.value
  if (!value || value.current === null || !value.max || value.max <= 0) return null
  return Math.max(0, Math.min(1, value.current / value.max))
})

const label = 'text-[0.65rem] font-semibold uppercase tracking-[0.22em] text-eldra-text-faint'
</script>

<template>
  <section
    class="mb-5"
    data-map-character-summary
    :data-summary-status="status"
    aria-label="Character summary"
  >
    <div
      v-if="status === 'loading'"
      class="eldra-glass-section rounded-none p-4 text-sm text-eldra-text-faint"
      role="status"
    >
      Loading character details…
    </div>

    <div
      v-else-if="status === 'error'"
      class="eldra-glass-section rounded-none p-4 text-sm text-eldra-text-soft"
      role="alert"
      data-summary-error
    >
      Character details could not be loaded right now. This is not a change to the character.
      <button
        type="button"
        class="eldra-button mt-3 block h-9 px-3 text-sm"
        data-summary-retry
        @click="retry"
      >
        Try again
      </button>
    </div>

    <p
      v-else-if="status === 'unavailable'"
      class="eldra-glass-section rounded-none p-4 text-sm text-eldra-text-faint"
      data-summary-unavailable
    >
      This character has no sheet details to show yet.
    </p>

    <div
      v-else-if="status === 'ready' && summary"
      class="grid gap-3"
    >
      <!-- Identity. The drawer's own header already carries the name. -->
      <div
        v-if="summary.imageUrl || identityLine"
        class="flex items-center gap-3"
      >
        <img
          v-if="summary.imageUrl"
          :src="summary.imageUrl"
          :alt="summary.name"
          class="size-14 shrink-0 border border-eldra-accent/32 object-cover"
        >
        <div
          v-if="identityLine"
          class="min-w-0 break-words text-sm text-eldra-text"
          data-summary-identity
        >
          {{ identityLine }}
        </div>
      </div>

      <!-- Combat essentials -->
      <div
        v-if="hp || summary.stats.length"
        class="eldra-glass-section rounded-none p-3"
      >
        <div
          v-if="hp"
          data-summary-hp
        >
          <div class="flex items-baseline justify-between gap-2">
            <span :class="label">Hit Points</span>
            <span class="text-lg font-semibold text-white">
              {{ hp.current ?? '—' }}<template v-if="hp.max !== null"><span class="text-eldra-text-faint"> / {{ hp.max }}</span></template>
              <span
                v-if="hp.temp"
                class="ml-1 text-sm font-medium text-eldra-accent-text"
                title="Temporary hit points"
              >+{{ hp.temp }} temp</span>
            </span>
          </div>
          <div
            v-if="hpFraction !== null"
            class="mt-1.5 h-1.5 w-full bg-black/40"
            aria-hidden="true"
          >
            <div
              class="h-full bg-eldra-accent/70"
              :style="{ width: `${Math.round(hpFraction * 100)}%` }"
            />
          </div>
        </div>

        <div
          v-if="summary.stats.length"
          class="mt-3 grid grid-cols-3 gap-2 text-center"
          :class="hp ? 'border-t border-eldra-accent/18 pt-3' : ''"
        >
          <div
            v-for="stat in summary.stats"
            :key="stat.key"
            data-summary-stat
          >
            <div class="text-lg font-semibold text-white">{{ stat.value }}</div>
            <div :class="[label, 'leading-tight']">{{ stat.label }}</div>
          </div>
        </div>
      </div>

      <!-- Conditions: only where the table's encounter already provides them -->
      <div
        v-if="props.conditions && props.conditions.length"
        class="flex flex-wrap items-center gap-1.5"
        data-summary-conditions
      >
        <span :class="label">Conditions</span>
        <span
          v-for="condition in props.conditions"
          :key="condition.id"
          class="eldra-gold-chip rounded-none border px-2 py-0.5 text-xs"
        >
          {{ condition.label }}<template v-if="condition.duration !== null"> ({{ condition.duration }})</template>
        </span>
      </div>

      <!-- Abilities -->
      <div
        v-if="summary.abilities.length"
        class="eldra-glass-section rounded-none p-3"
      >
        <div :class="label">Abilities</div>
        <div class="mt-2 grid grid-cols-3 gap-1.5">
          <div
            v-for="ability in summary.abilities"
            :key="ability.key"
            class="eldra-glass-row rounded-none px-2 py-1.5 text-center"
            data-summary-ability
          >
            <div class="truncate text-[0.6rem] uppercase tracking-[0.14em] text-eldra-text-faint">{{ ability.label.slice(0, 3) }}</div>
            <div class="text-base font-semibold text-white">{{ ability.modifier || ability.score }}</div>
            <div
              v-if="ability.modifier && ability.score"
              class="text-xs text-eldra-text-soft"
            >
              {{ ability.score }}
            </div>
          </div>
        </div>
      </div>

      <!-- Saving throws -->
      <div
        v-if="summary.saves.length"
        class="eldra-glass-section rounded-none p-3"
      >
        <div :class="label">Saving Throws</div>
        <ul class="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <li
            v-for="save in summary.saves"
            :key="save.key"
            class="flex items-baseline justify-between gap-2"
            :class="save.proficient ? 'text-white' : 'text-eldra-text-soft'"
            data-summary-save
          >
            <span class="min-w-0 break-words">
              <span v-if="save.proficient" class="text-eldra-accent-text" title="Proficient" aria-label="Proficient">◆ </span>{{ save.label }}
            </span>
            <span class="font-semibold">{{ save.value }}</span>
          </li>
        </ul>
      </div>

      <!-- Senses and trained skills -->
      <div
        v-if="summary.senses.length || summary.skills.length"
        class="eldra-glass-section rounded-none p-3"
      >
        <template v-if="summary.senses.length">
          <div :class="label">Senses</div>
          <ul class="mt-1.5 text-sm text-eldra-text-soft">
            <li
              v-for="sense in summary.senses"
              :key="sense.key"
            >
              {{ sense.label }} {{ sense.value }}
            </li>
          </ul>
        </template>
        <template v-if="summary.skills.length">
          <div
            :class="[label, summary.senses.length ? 'mt-3' : '']"
          >
            Trained Skills
          </div>
          <ul class="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-sm text-eldra-text-soft">
            <li
              v-for="skill in summary.skills"
              :key="skill.key"
              class="flex items-baseline justify-between gap-2"
              data-summary-skill
            >
              <span class="truncate">{{ skill.label }}</span>
              <span class="font-semibold text-white">{{ skill.value }}</span>
            </li>
          </ul>
        </template>
      </div>

      <!-- Tracked resources -->
      <div
        v-if="summary.resources.length"
        class="eldra-glass-section rounded-none p-3"
      >
        <div :class="label">Resources</div>
        <ul class="mt-1.5 grid gap-1 text-sm text-eldra-text-soft">
          <li
            v-for="resource in summary.resources"
            :key="resource.id"
            class="flex items-baseline justify-between gap-2"
            data-summary-resource
          >
            <span class="truncate">{{ resource.label }}</span>
            <span class="font-semibold text-white">{{ resource.remaining }} / {{ resource.max }}</span>
          </li>
        </ul>
      </div>

      <p
        v-if="summary.rules.available === false"
        class="text-xs text-eldra-text-faint"
        data-summary-rules-note
      >
        {{ summary.rules.message }}
      </p>

      <p
        v-if="refreshFailed"
        class="text-xs text-eldra-text-faint"
        role="status"
        data-summary-stale
      >
        Showing the last details loaded. Updating failed.
        <button
          type="button"
          class="underline"
          @click="retry"
        >
          Try again
        </button>
      </p>
    </div>
  </section>
</template>
