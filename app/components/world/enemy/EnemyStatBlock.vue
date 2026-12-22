<script setup lang="ts">
// The enemy stat-block presentation -- the body of the Enemies page's summary
// rail, extracted so the same presentation also serves the World Map's GM
// token inspector and floating stat-block window. It renders what it is
// given and decides nothing about who may see it: callers fetch the record
// through a route that has already authorized the viewer. See map-tokens.md,
// "Catalogue access versus encounter-private information".
import { enemySummaryText, enemyChallengeLabel, enemyCreatureTypeLabel, formatAlignment, formatLanguages, formatSize, initialsFor, scoreMod, actionTypeLabel } from '~/lib/eldra/enemy-statblock-format'
import { render5eText } from '~/utils/render5e'
import { renderMarkdown } from '~/utils/renderMarkdown'

const props = defineProps<{
  // { title, imageUrl, statblock, actions, monsterProfile, summary }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed Directus-shaped record, as on the Enemies page
  enemy: any
}>()

const summary = computed(() => enemySummaryText(props.enemy))
</script>

<template>
  <div class="space-y-5">
    <slot name="top" />
    <div
      v-if="enemy.imageUrl"
      class="eldra-image-frame overflow-hidden rounded-none border bg-black/20"
    >
      <img
        :src="enemy.imageUrl"
        :alt="enemy.title"
        class="h-64 w-full object-cover object-[center_12%]"
      >
    </div>

    <div v-else class="flex h-64 items-center justify-center rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] text-4xl font-semibold text-[#d8ceb8]">
      {{ initialsFor(enemy.title) }}
    </div>

    <div class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4">
      <div class="grid grid-cols-2 gap-3 text-sm">
        <div><span class="text-[#b5a88d]">CR:</span> <span class="text-white">{{ enemyChallengeLabel(enemy) }}</span></div>
        <div><span class="text-[#b5a88d]">AC:</span> <span class="text-white">{{ enemy.statblock?.armor_class ?? '—' }}</span></div>
        <div><span class="text-[#b5a88d]">HP:</span> <span class="text-white">{{ enemy.statblock?.hit_points_average ?? '—' }}</span></div>
        <div><span class="text-[#b5a88d]">Type:</span> <span class="text-white">{{ enemyCreatureTypeLabel(enemy) }}</span></div>
        <div><span class="text-[#b5a88d]">Size:</span> <span class="text-white">{{ formatSize(enemy.statblock?.size_json) }}</span></div>
        <div><span class="text-[#b5a88d]">Align:</span> <span class="text-white">{{ formatAlignment(enemy.statblock?.alignment_json) }}</span></div>
      </div>
    </div>

    <div class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4">
      <div class="mb-3 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Abilities</div>
      <div class="grid grid-cols-3 gap-3 text-center">
        <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
          <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">STR</div>
          <div class="mt-1 text-lg font-semibold text-white">{{ enemy.statblock?.str_score ?? '—' }}</div>
          <div class="text-xs text-[#b5a88d]">{{ scoreMod(enemy.statblock?.str_score) }}</div>
        </div>
        <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
          <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">DEX</div>
          <div class="mt-1 text-lg font-semibold text-white">{{ enemy.statblock?.dex_score ?? '—' }}</div>
          <div class="text-xs text-[#b5a88d]">{{ scoreMod(enemy.statblock?.dex_score) }}</div>
        </div>
        <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
          <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">CON</div>
          <div class="mt-1 text-lg font-semibold text-white">{{ enemy.statblock?.con_score ?? '—' }}</div>
          <div class="text-xs text-[#b5a88d]">{{ scoreMod(enemy.statblock?.con_score) }}</div>
        </div>
        <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
          <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">INT</div>
          <div class="mt-1 text-lg font-semibold text-white">{{ enemy.statblock?.int_score ?? '—' }}</div>
          <div class="text-xs text-[#b5a88d]">{{ scoreMod(enemy.statblock?.int_score) }}</div>
        </div>
        <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
          <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">WIS</div>
          <div class="mt-1 text-lg font-semibold text-white">{{ enemy.statblock?.wis_score ?? '—' }}</div>
          <div class="text-xs text-[#b5a88d]">{{ scoreMod(enemy.statblock?.wis_score) }}</div>
        </div>
        <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
          <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">CHA</div>
          <div class="mt-1 text-lg font-semibold text-white">{{ enemy.statblock?.cha_score ?? '—' }}</div>
          <div class="text-xs text-[#b5a88d]">{{ scoreMod(enemy.statblock?.cha_score) }}</div>
        </div>
      </div>
    </div>

    <div class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4 text-sm leading-7 text-slate-200">
      <div class="mb-2 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Languages</div>
      {{ formatLanguages(enemy.statblock?.languages_json) }}
    </div>

    <div
      v-if="summary"
      class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4 text-sm leading-7 text-slate-200"
    >
      <div class="mb-2 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Summary</div>
      <div
        class="markdown-content eldra-rich-content text-[15px] leading-7 text-slate-200"
        v-html="renderMarkdown(summary)"
      ></div>
    </div>

    <div
      v-if="enemy.actions?.length"
      class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4"
    >
      <div class="mb-3 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Actions</div>

      <div class="space-y-4">
        <div
          v-for="action in enemy.actions"
          :key="`${action.action_type}-${action.id}`"
          class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="font-medium text-white">{{ action.name }}</div>
            <div class="text-[11px] uppercase tracking-[0.15em] text-slate-500">{{ actionTypeLabel(action.action_type) }}</div>
          </div>
          <div class="mt-2 text-sm leading-7 text-slate-200">{{ render5eText(action.text) }}</div>
          <slot name="action" :action="action" />
        </div>
      </div>
    </div>
  </div>
</template>
