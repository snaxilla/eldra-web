<script setup lang="ts">
// Stays ahead of definePageMeta() rather than adding another instance of
// this file's own pre-existing "imports after definePageMeta" pattern --
// the same exception precedent established elsewhere this session for
// new imports. The other imports below (pre-existing, including an
// unrelated thumbnail-URL change already in this file before this task)
// are left exactly where they were.
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'

definePageMeta({
  layout: 'world-workspace'
})

import { render5eText } from '~/utils/render5e'
import { renderMarkdown } from '~/utils/renderMarkdown'
import { canEditWorldSettings } from '~/lib/eldra/world-settings-eligibility'

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))
const mode = useState<'play' | 'build'>('world-workspace-mode', () => 'play')

const search = ref('')
const enemyViewOptions = [
  { key: 'grid', label: 'Grid', icon: 'i-lucide-layout-grid' },
  { key: 'list', label: 'List', icon: 'i-lucide-list' }
] as const

type EnemyView = typeof enemyViewOptions[number]['key']

const enemyView = ref<EnemyView>('grid')
const enemyTypeFilter = ref('all')
const enemyCrFilter = ref('all')

const selectedEnemyId = ref<string | null>(null)
// World-Wide Search pass -- see WorldSearchFallbackDrawer.vue's own
// header for why this page (its own bespoke inline rail, not the shared
// WorldEntityContextDrawer) needs a separate fallback drawer for search
// results, and why the two must close each other to avoid stacking. A
// `watch`, not a call inside `selectEnemy()` alone -- this page has (at
// least) two separate write sites for `selectedEnemyId` (the card's own
// `@click="selectEnemy(enemy)"` AND its "Details" button's own inline
// `@click.stop="selectedEnemyId = ..."`), and a watch catches every
// current and future one uniformly, the same reasoning
// WorldEntityInteractivePage.vue's own `emit('select')` watch already
// uses for the identical problem.
const fallbackDrawerRef = ref<{ clear: () => void } | null>(null)
watch(selectedEnemyId, (id) => {
  if (id) fallbackDrawerRef.value?.clear()
})
const confirmDelete = ref(false)
const deleting = ref(false)
const deleteError = ref('')

const { data: world } = await useFetch(() => `/api/worlds/${worldId.value}`)
const { data: enemies, pending, error, refresh } = await useFetch(() => `/api/worlds/${worldId.value}/enemies`, {
  default: () => []
})

const canEditPageSettings = computed(() => canEditWorldSettings(world.value?.capabilities))

function imageUrlForEnemy(enemy: any) {
  if (enemy?.imageUrl) return String(enemy.imageUrl)
  if (enemy?.image_url) return String(enemy.image_url)

  const image = enemy?.blocks?.find?.((block: any) => block?.data?.image)?.data?.image
  if (!image) return null

  if (typeof image === 'string') return `/api/assets/${image}`
  if (typeof image === 'object') {
    if (image.image_url) return image.image_url
    if (image.file_id) return `/api/assets/${image.file_id}`
    if (image.id) return `/api/assets/${image.id}`
  }

  return null
}

function initialsFor(name: string) {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)

  if (!words.length) return '?'
  return words.map(w => w[0]?.toUpperCase() || '').join('')
}

function enemyReadableText(value: any): string {
  if (value === null || value === undefined) return ''

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed || trimmed === '[object Object]') return ''

    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return enemyReadableText(JSON.parse(trimmed))
      } catch {}
    }

    return trimmed
  }

  if (Array.isArray(value)) {
    return value
      .map(enemyReadableText)
      .map((item) => item.trim())
      .filter((item) => item && item !== '[object Object]')
      .filter((item, index, list) => list.indexOf(item) === index)
      .join(' / ')
  }

  if (typeof value === 'object') {
    const type = enemyReadableText(value.type || value.creature_type || value.creatureType || '')
    const tags = Array.isArray(value.tags)
      ? value.tags.map(enemyReadableText).filter(Boolean)
      : []

    if (type && tags.length) return `${type} (${tags.join(', ')})`
    if (type) return type

    for (const key of [
      'label',
      'name',
      'title',
      'value',
      'cr',
      'challenge_rating',
      'challengeRating',
      'alignment',
      'size'
    ]) {
      const found = enemyReadableText(value[key])
      if (found) return found
    }

    return Object.values(value)
      .map(enemyReadableText)
      .map((item) => item.trim())
      .filter((item) => item && item !== '[object Object]')
      .slice(0, 3)
      .join(' / ')
  }

  return ''
}

function formatSize(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}


function formatAlignment(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}


function formatLanguages(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}


function formatCreatureType(value: any) {
  const clean = enemyReadableText(value)
  return clean || '-'
}


function scoreMod(score: number | null | undefined) {
  if (typeof score !== 'number') return ''
  const mod = Math.floor((score - 10) / 2)
  return `${mod >= 0 ? '+' : ''}${mod}`
}

function actionTypeLabel(value: string) {
  if (value === 'trait') return 'Trait'
  if (value === 'bonus') return 'Bonus Action'
  if (value === 'reaction') return 'Reaction'
  if (value === 'legendary') return 'Legendary'
  if (value === 'mythic') return 'Mythic'
  if (value === 'lair') return 'Lair'
  return 'Action'
}

function looksLikeDescriptiveParagraph(value: string) {
  const text = String(value || '').trim()
  if (!text) return false
  if (text.length < 40) return false
  if (!/[a-z]/i.test(text)) return false
  if (text.includes('|')) return false
  return true
}

function findFirstDescriptiveText(value: any): string {
  if (value == null) return ''

  if (typeof value === 'string') {
    const text = value.trim()
    return looksLikeDescriptiveParagraph(text) ? text : ''
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstDescriptiveText(item)
      if (found) return found
    }
    return ''
  }

  if (typeof value === 'object') {
    if (typeof value.entry === 'string') {
      const text = value.entry.trim()
      if (looksLikeDescriptiveParagraph(text)) return text
    }

    if (Array.isArray(value.entries)) {
      const found = findFirstDescriptiveText(value.entries)
      if (found) return found
    }

    if (Array.isArray(value.items)) {
      const found = findFirstDescriptiveText(value.items)
      if (found) return found
    }
  }

  return ''
}

function getEnemySummary(enemy: any) {
  const fluffSummary = findFirstDescriptiveText(enemy?.monsterProfile?.fluff_json?.entries)
  if (fluffSummary) return fluffSummary

  const storedSummary = String(enemy?.summary || '').trim()
  if (looksLikeDescriptiveParagraph(storedSummary)) return storedSummary

  return storedSummary
}



// The Build-mode "nothing selected" aside that used to reserve this
// space is gone -- Page Presentation now opens from the explicit
// "Customize Page" button in the header instead, independent of `mode`.
const enemyDetailRailOpen = computed(() => Boolean(selectedEnemy.value))

const enemyPageShellClass = computed(() => [
  'min-w-0 p-6 transition-[margin,max-width] duration-200',
  enemyDetailRailOpen.value
    ? 'mx-0 max-w-none xl:mr-[404px]'
    : 'mx-auto max-w-[1700px]'
])

function enemyTitleCase(value: any) {
  return enemyReadableText(value)
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}


function parseJsonish(value: any) {
  if (typeof value !== 'string') return value

  const trimmed = value.trim()
  if (!trimmed) return value

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return value
    }
  }

  return value
}

function enemyChallengeValue(enemy: any) {
  const raw = parseJsonish(enemy?.statblock?.challenge_rating)

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return String(raw.cr ?? raw.challenge_rating ?? raw.challengeRating ?? raw.value ?? '').trim()
  }

  return String(raw ?? '').replace(/^CR\s*/i, '').trim()
}

function enemyChallengeLabel(enemy: any) {
  return enemyChallengeValue(enemy) || '—'
}

function enemyCrSortValue(label: any) {
  const clean = String(label || '').replace(/^CR\s*/i, '').trim()

  if (!clean || clean === '—') return 9999

  const fraction = clean.match(/^(\d+)\s*\/\s*(\d+)$/)
  if (fraction) {
    const numerator = Number(fraction[1])
    const denominator = Number(fraction[2])
    if (Number.isFinite(numerator) && Number.isFinite(denominator) && denominator) {
      return numerator / denominator
    }
  }

  const parsed = Number(clean)
  return Number.isFinite(parsed) ? parsed : 9998
}

function enemyCreatureTypeLabel(enemy: any) {
  const formatted = formatCreatureType(enemy?.statblock?.creature_type)
  const label = enemyTitleCase(formatted === '-' ? '' : formatted)

  if (!label || label === '[Object Object]') return 'Unknown Type'

  return label
}


function enemySearchHaystack(enemy: any) {
  return [
    enemy?.title,
    enemy?.summary,
    getEnemySummary(enemy),
    enemyCreatureTypeLabel(enemy),
    enemyChallengeLabel(enemy),
    formatSize(enemy?.statblock?.size_json),
    enemy?.statblock?.armor_class,
    enemy?.statblock?.hit_points_average
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

function enemyMetaLines(enemy: any) {
  const statblock = enemy?.statblock || {}

  const lines = [
    `Type: ${enemyCreatureTypeLabel(enemy)}`,
    `CR: ${enemyChallengeLabel(enemy)}`,
    statblock?.armor_class || statblock?.armorClass ? `AC: ${statblock.armor_class || statblock.armorClass}` : '',
    statblock?.hit_points_average || statblock?.hitPointsAverage ? `HP: ${statblock.hit_points_average || statblock.hitPointsAverage}` : '',
    formatSize(statblock?.size_json || statblock?.size) !== '—' ? `Size: ${formatSize(statblock?.size_json || statblock?.size)}` : '',
    formatAlignment(statblock?.alignment_json || statblock?.alignment) !== '—' ? `Align: ${formatAlignment(statblock?.alignment_json || statblock?.alignment)}` : ''
  ]

  return lines
    .map((line) => String(line || '').trim())
    .filter(Boolean)
}


function optionCounts(list: any[], labelFor: (item: any) => string) {
  const counts = new Map<string, number>()

  for (const item of list) {
    const label = labelFor(item)
    if (!label) continue
    counts.set(label, (counts.get(label) || 0) + 1)
  }

  return counts
}

const enemyTypeOptions = computed(() => {
  const list = Array.isArray(enemies.value) ? enemies.value : []
  const counts = optionCounts(list, enemyCreatureTypeLabel)

  return [
    { key: 'all', label: 'All Types', count: list.length },
    ...Array.from(counts.entries())
      .map(([label, count]) => ({ key: label, label, count }))
      .sort((a, b) => a.label.localeCompare(b.label))
  ]
})

const enemyCrOptions = computed(() => {
  const list = (Array.isArray(enemies.value) ? enemies.value : [])
    .filter((enemy: any) =>
      enemyTypeFilter.value === 'all' ||
      enemyCreatureTypeLabel(enemy) === enemyTypeFilter.value
    )

  const counts = optionCounts(list, enemyChallengeLabel)

  return [
    { key: 'all', label: 'All CR', count: list.length },
    ...Array.from(counts.entries())
      .map(([label, count]) => ({ key: label, label: `CR ${label}`, count }))
      .sort((a, b) => enemyCrSortValue(a.key) - enemyCrSortValue(b.key))
  ]
})

const enemyResultsClass = computed(() => [
  'mt-6',
  enemyView.value === 'list'
    ? 'enemies-roster-list'
    : 'enemies-roster-grid'
])

const filteredEnemies = computed(() => {
  const q = search.value.trim().toLowerCase()

  return (Array.isArray(enemies.value) ? enemies.value : [])
    .filter((enemy: any) =>
      enemyTypeFilter.value === 'all' ||
      enemyCreatureTypeLabel(enemy) === enemyTypeFilter.value
    )
    .filter((enemy: any) =>
      enemyCrFilter.value === 'all' ||
      enemyChallengeLabel(enemy) === enemyCrFilter.value
    )
    .filter((enemy: any) => !q || enemySearchHaystack(enemy).includes(q))
    .sort((a: any, b: any) => String(a?.title || '').localeCompare(String(b?.title || '')))
})

watch(enemyTypeFilter, () => {
  if (enemyCrFilter.value === 'all') return

  const valid = enemyCrOptions.value.some((option) => option.key === enemyCrFilter.value)
  if (!valid) enemyCrFilter.value = 'all'
})


const selectedEnemy = computed(() => {
  if (!selectedEnemyId.value) return null
  return (enemies.value || []).find((enemy: any) => String(enemy.id) === String(selectedEnemyId.value)) || null
})

const selectedEnemySummary = computed(() => {
  if (!selectedEnemy.value) return ''

  if (selectedEnemy.value?.monsterProfile?.fluff_markdown) {
    return selectedEnemy.value.monsterProfile.fluff_markdown
  }
  if (!selectedEnemy.value) return ''
  return getEnemySummary(selectedEnemy.value)
})

watch(filteredEnemies, (items) => {
  if (!items.length && selectedEnemyId.value) {
    selectedEnemyId.value = null
    return
  }

  if (selectedEnemyId.value) {
    const stillExists = items.some((enemy: any) => String(enemy.id) === String(selectedEnemyId.value))
    if (!stillExists) selectedEnemyId.value = null
  }
}, { deep: true })

function selectEnemy(enemy: any) {
  selectedEnemyId.value = String(enemy.id)
  confirmDelete.value = false
}

function clearSelectedEnemy() {
  selectedEnemyId.value = null
  confirmDelete.value = false
}

async function deleteEnemy() {
  if (!selectedEnemy.value) return

  deleteError.value = ''
  deleting.value = true

  try {
    const id = selectedEnemy.value.id

    await $fetch(`/api/worlds/${worldId.value}/enemies/${id}`, {
      method: 'DELETE'
    })

    await refresh()

    if (selectedEnemyId.value === String(id)) {
      selectedEnemyId.value = null
    }

    confirmDelete.value = false
  } catch (error: any) {
    deleteError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to delete enemy.'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <!-- `display: contents` -- never participates in layout itself; exists
       only to satisfy Vue's single-template-root convention once a
       second, independent `WorldSearchFallbackDrawer` sibling
       (position: fixed, so layout-inert either way) is added below. -->
  <div class="contents">
  <div class="h-full overflow-y-auto overflow-x-hidden bg-transparent">
    <div data-enemies-page-shell :data-enemy-rail-open="enemyDetailRailOpen ? 'true' : 'false'" :class="enemyPageShellClass">
      <div class="min-w-0">
        <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl">
          <div class="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
            <div>
              <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">Enemies</div>
              <h1 class="mt-2 text-3xl font-semibold text-white">{{ world?.name || 'World' }}</h1>
              <p class="mt-2 max-w-3xl text-sm text-[#d8ceb8]">
                Browse imported enemies, statblocks, and actions for quick tabletop reference.
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                class="eldra-button rounded-none px-4 py-2.5 text-sm text-slate-200 transition hover:bg-white/[0.08]"
                @click="refresh()"
              >
                Refresh
              </button>

              <WorldPageCustomizeButton
                :world-id="worldId"
                page-key="enemies"
                title="Enemies"
                :can-edit="canEditPageSettings"
                scope-note="Background and presentation mode for the Enemies page. This does not affect the rest of the World."
              />
            </div>
          </div>

          <div class="mt-5">
            <input
              v-model="search"
              type="text"
              placeholder="Search enemies..."
              class="w-full rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] px-4 py-3 text-sm text-white placeholder-slate-400 outline-none transition focus:border-sky-400/30 focus:bg-white/[0.06]"
            >
          </div>

          <div
            data-enemy-browse-controls
            class="mt-4 space-y-3"
          >
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="text-xs uppercase tracking-[0.28em] text-[#9f9278]">
                Results
                <span class="text-[#d8ceb8]">({{ filteredEnemies.length }})</span>
              </div>

              <div class="inline-flex overflow-hidden rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(8,17,27,0.42)]">
                <button
                  v-for="option in enemyViewOptions"
                  :key="option.key"
                  type="button"
                  class="inline-flex items-center gap-2 border-r border-[rgba(201,164,90,0.14)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] last:border-r-0 transition"
                  :class="enemyView === option.key
                    ? 'bg-[rgba(201,164,90,0.16)] text-[#fff7df]'
                    : 'text-[#b5a88d] hover:bg-[rgba(201,164,90,0.08)] hover:text-[#fff7df]'"
                  @click="enemyView = option.key"
                >
                  <UIcon :name="option.icon" class="h-4 w-4" />
                  <span>{{ option.label }}</span>
                </button>
              </div>
            </div>

            <div class="flex flex-wrap gap-2">
              <button
                v-for="option in enemyTypeOptions"
                :key="option.key"
                type="button"
                class="rounded-none border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] transition"
                :class="enemyTypeFilter === option.key
                  ? 'border-[rgba(201,164,90,0.62)] bg-[rgba(201,164,90,0.16)] text-[#fff7df]'
                  : 'border-[rgba(65,82,103,0.70)] bg-[rgba(8,17,27,0.42)] text-[#b5a88d] hover:border-[rgba(201,164,90,0.36)] hover:text-[#fff7df]'"
                @click="enemyTypeFilter = option.key"
              >
                <span>{{ option.label }}</span>
                <span class="ml-1 opacity-70">{{ option.count }}</span>
              </button>
            </div>

            <div class="flex flex-wrap gap-2">
              <button
                v-for="option in enemyCrOptions"
                :key="option.key"
                type="button"
                class="rounded-none border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] transition"
                :class="enemyCrFilter === option.key
                  ? 'border-[rgba(201,164,90,0.62)] bg-[rgba(201,164,90,0.16)] text-[#fff7df]'
                  : 'border-[rgba(65,82,103,0.70)] bg-[rgba(8,17,27,0.42)] text-[#b5a88d] hover:border-[rgba(201,164,90,0.36)] hover:text-[#fff7df]'"
                @click="enemyCrFilter = option.key"
              >
                <span>{{ option.label }}</span>
                <span class="ml-1 opacity-70">{{ option.count }}</span>
              </button>
            </div>
          </div>
        </section>

        <section
          v-if="pending"
          class="mt-6 eldra-panel rounded-none p-6 text-[#d8ceb8] shadow-xl"
        >
          Loading enemies...
        </section>

        <section
          v-else-if="error"
          class="mt-6 eldra-empty rounded-none border border-red-500/30 bg-red-500/10 p-10 text-center shadow-xl"
        >
          <div class="text-lg font-medium text-red-100">Failed to load enemies</div>
          <p class="mt-2 text-sm text-red-200">
            {{ error?.data?.statusMessage || error?.data?.message || error?.message || 'Something went wrong loading this World\'s enemies.' }}
          </p>
        </section>

        <section
          v-else-if="!filteredEnemies.length"
          class="mt-6 eldra-empty rounded-none p-10 text-center shadow-xl"
        >
          <div class="text-lg font-medium text-white">No enemies found</div>
          <p class="mt-2 text-sm text-[#d8ceb8]">
            Import monsters from the Importer page, then come back here to browse them.
          </p>
        </section>

        <section
          v-else
          data-enemies-roster-grid
          :class="enemyResultsClass"
        >
          <div data-enemy-card
            v-for="enemy in filteredEnemies"
            :key="enemy.id"
            class="eldra-ornate-card eldra-frame-corners eldra-frame-medallion eldra-corner-runes eldra-card-glyph group cursor-pointer overflow-hidden rounded-none border backdrop-blur-xl transition hover:border-[rgba(201,164,90,0.62)]"
            :class="selectedEnemyId === String(enemy.id)
              ? 'eldra-selected-glow scale-[1.025]'
              : 'opacity-95'"
            @click="selectEnemy(enemy)"
          >
            <div :class="[
                'eldra-collection-card-body grid',
                enemyView === 'list'
                  ? 'min-h-[156px] grid-cols-[112px_minmax(0,1fr)]'
                  : 'min-h-[280px] grid-cols-[minmax(128px,160px)_minmax(0,1fr)]'
              ]">
              <div class="eldra-card-image-well eldra-image-frame border-r border-[rgba(201,164,90,0.22)] bg-black/20">
                <img
                  v-if="imageUrlForEnemy(enemy)"
                  :src="imageUrlForEnemy(enemy)"
                  :alt="enemy.title"
                  class="eldra-card-image-fill h-full w-full object-cover object-[center_18%]"
                >
                <div
                  v-else
                  class="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-900/90 to-slate-800/80 text-2xl font-semibold text-slate-200"
                >
                  {{ initialsFor(enemy.title) }}
                </div>
              </div>

              <div class="flex min-w-0 flex-col p-5">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <div class="truncate text-[1.55rem] font-semibold leading-tight text-white">
                      {{ enemy.title }}
                    </div>
                  </div>

                  <span class="eldra-gold-chip eldra-rune-label shrink-0 rounded-none border px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.18em]">
                    CR {{ enemyChallengeLabel(enemy) }}
                  </span>
                </div>

                                <div
                  data-enemy-card-main
                  class="mt-4 min-w-0"
                >
                  <div
                    v-if="enemyMetaLines(enemy).length"
                    data-enemy-smart-meta
                    class="flex flex-wrap gap-1.5"
                  >
                    <span
                      v-for="line in enemyMetaLines(enemy).slice(0, enemyView === 'list' ? 6 : 4)"
                      :key="line"
                      class="rounded-none border border-[rgba(201,164,90,0.18)] bg-[rgba(201,164,90,0.08)] px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#d8ceb8]"
                    >
                      {{ line }}
                    </span>
                  </div>

                  <p
                    v-if="getEnemySummary(enemy)"
                    data-enemy-card-summary
                    class="mt-3 line-clamp-3 text-sm leading-7 text-[#d8ceb8]"
                  >
                    {{ getEnemySummary(enemy) }}
                  </p>
                </div>

                
                <div
                  data-enemy-card-actions
                  class="mt-auto flex flex-wrap gap-2 pt-5"
                >
                  <button
                    type="button"
                    class="rounded-none border border-[rgba(201,164,90,0.28)] bg-[rgba(201,164,90,0.10)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#fff7df] transition hover:border-[rgba(201,164,90,0.56)] hover:bg-[rgba(201,164,90,0.18)]"
                    @click.stop="selectedEnemyId = String(enemy.id)"
                  >
                    Details
                  </button>

                  <NuxtLink
                    v-if="enemy.__source !== 'catalogue'"
                    :to="`/worlds/${worldId}/entities/${enemy.entityId || enemy.entity_id || enemy.id}`"
                    class="rounded-none border border-[rgba(65,82,103,0.70)] bg-[rgba(8,17,27,0.52)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#d8ceb8] transition hover:border-[rgba(201,164,90,0.38)] hover:text-[#fff7df]"
                    @click.stop
                  >
                    Open Article
                  </NuxtLink>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <Transition enter-from-class="translate-x-full opacity-0" enter-active-class="transition duration-200" leave-to-class="translate-x-full opacity-0" leave-active-class="transition duration-200">
      <aside
        v-if="selectedEnemy"
        class="eldra-ornate-panel eldra-frame-corners fixed right-0 top-0 z-30 h-full w-[380px] max-w-[calc(100vw-1rem)] overflow-y-auto overflow-x-hidden border-l backdrop-blur-xl"
      >
        <div class="flex h-full flex-col">
          <div class="flex items-start justify-between gap-3 border-b border-[rgba(201,164,90,0.22)] px-5 py-5">
            <div class="min-w-0">
              <div class="text-xs uppercase tracking-[0.35em] text-[#9f9278]">Summary</div>
              <h2 class="mt-3 truncate text-2xl font-semibold text-white">{{ selectedEnemy.title }}</h2>
            </div>

            <button
              type="button"
              class="eldra-button rounded-none p-2 text-[#b5a88d] transition hover:bg-white/[0.08] hover:text-white"
              @click="clearSelectedEnemy"
            >
              <UIcon name="i-lucide-x" class="h-4 w-4" />
            </button>
          </div>

          <div class="flex-1 overflow-y-auto px-5 py-5 space-y-5">
            <div
              v-if="selectedEnemy.imageUrl"
              class="eldra-image-frame overflow-hidden rounded-none border bg-black/20"
            >
              <img
                :src="selectedEnemy.imageUrl"
                :alt="selectedEnemy.title"
                class="h-64 w-full object-cover object-[center_12%]"
              >
            </div>

            <div v-else class="flex h-64 items-center justify-center rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] text-4xl font-semibold text-[#d8ceb8]">
              {{ initialsFor(selectedEnemy.title) }}
            </div>

            <div class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4">
              <div class="grid grid-cols-2 gap-3 text-sm">
                <div><span class="text-[#b5a88d]">CR:</span> <span class="text-white">{{ enemyChallengeLabel(selectedEnemy) }}</span></div>
                <div><span class="text-[#b5a88d]">AC:</span> <span class="text-white">{{ selectedEnemy.statblock?.armor_class ?? '—' }}</span></div>
                <div><span class="text-[#b5a88d]">HP:</span> <span class="text-white">{{ selectedEnemy.statblock?.hit_points_average ?? '—' }}</span></div>
                <div><span class="text-[#b5a88d]">Type:</span> <span class="text-white">{{ enemyCreatureTypeLabel(selectedEnemy) }}</span></div>
                <div><span class="text-[#b5a88d]">Size:</span> <span class="text-white">{{ formatSize(selectedEnemy.statblock?.size_json) }}</span></div>
                <div><span class="text-[#b5a88d]">Align:</span> <span class="text-white">{{ formatAlignment(selectedEnemy.statblock?.alignment_json) }}</span></div>
              </div>
            </div>

            <div class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4">
              <div class="mb-3 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Abilities</div>
              <div class="grid grid-cols-3 gap-3 text-center">
                <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
                  <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">STR</div>
                  <div class="mt-1 text-lg font-semibold text-white">{{ selectedEnemy.statblock?.str_score ?? '—' }}</div>
                  <div class="text-xs text-[#b5a88d]">{{ scoreMod(selectedEnemy.statblock?.str_score) }}</div>
                </div>
                <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
                  <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">DEX</div>
                  <div class="mt-1 text-lg font-semibold text-white">{{ selectedEnemy.statblock?.dex_score ?? '—' }}</div>
                  <div class="text-xs text-[#b5a88d]">{{ scoreMod(selectedEnemy.statblock?.dex_score) }}</div>
                </div>
                <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
                  <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">CON</div>
                  <div class="mt-1 text-lg font-semibold text-white">{{ selectedEnemy.statblock?.con_score ?? '—' }}</div>
                  <div class="text-xs text-[#b5a88d]">{{ scoreMod(selectedEnemy.statblock?.con_score) }}</div>
                </div>
                <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
                  <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">INT</div>
                  <div class="mt-1 text-lg font-semibold text-white">{{ selectedEnemy.statblock?.int_score ?? '—' }}</div>
                  <div class="text-xs text-[#b5a88d]">{{ scoreMod(selectedEnemy.statblock?.int_score) }}</div>
                </div>
                <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
                  <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">WIS</div>
                  <div class="mt-1 text-lg font-semibold text-white">{{ selectedEnemy.statblock?.wis_score ?? '—' }}</div>
                  <div class="text-xs text-[#b5a88d]">{{ scoreMod(selectedEnemy.statblock?.wis_score) }}</div>
                </div>
                <div class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3">
                  <div class="text-[11px] uppercase tracking-[0.18em] text-slate-500">CHA</div>
                  <div class="mt-1 text-lg font-semibold text-white">{{ selectedEnemy.statblock?.cha_score ?? '—' }}</div>
                  <div class="text-xs text-[#b5a88d]">{{ scoreMod(selectedEnemy.statblock?.cha_score) }}</div>
                </div>
              </div>
            </div>

            <div class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4 text-sm leading-7 text-slate-200">
              <div class="mb-2 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Languages</div>
              {{ formatLanguages(selectedEnemy.statblock?.languages_json) }}
            </div>

            <div
              v-if="selectedEnemySummary"
              class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4 text-sm leading-7 text-slate-200"
            >
              <div class="mb-2 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Summary</div>
              <div
                class="markdown-content eldra-rich-content text-[15px] leading-7 text-slate-200"
                v-html="renderMarkdown(selectedEnemySummary)"
              ></div>
            </div>

            <div
              v-if="selectedEnemy.actions?.length"
              class="eldra-corner-runes rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.72)] p-4"
            >
              <div class="mb-3 text-xs uppercase tracking-[0.25em] text-[#9f9278]">Actions</div>

              <div class="space-y-4">
                <div
                  v-for="action in selectedEnemy.actions"
                  :key="`${action.action_type}-${action.id}`"
                  class="rounded-none border border-[rgba(201,164,90,0.18)] bg-black/10 p-3"
                >
                  <div class="flex items-center justify-between gap-3">
                    <div class="font-medium text-white">{{ action.name }}</div>
                    <div class="text-[11px] uppercase tracking-[0.15em] text-slate-500">{{ actionTypeLabel(action.action_type) }}</div>
                  </div>
                  <div class="mt-2 text-sm leading-7 text-slate-200">{{ render5eText(action.text) }}</div>
                </div>
              </div>
            </div>
          </div>

          <div v-if="deleteError" class="px-5 pt-3 text-sm text-red-300">
            {{ deleteError }}
          </div>

          <div class="border-t border-[rgba(201,164,90,0.22)] p-5">
            <!-- Catalogue-sourced enemies (an imported, published Content Pack entry,
                 not a World-authored/homebrew `entities` row) have nothing in `entities`
                 to delete or link an article for -- see catalogue-entity-bridge.ts's own
                 header. Delete and Open Article only apply to a legacy/homebrew row. -->
            <div v-if="mode === 'build' && selectedEnemy.__source !== 'catalogue'" class="flex gap-3 mb-3">
              <button
                v-if="!confirmDelete"
                type="button"
                class="flex-1 rounded-none border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-100 hover:bg-red-500/20"
                @click="confirmDelete = true"
              >
                Delete
              </button>

              <button
                v-else
                type="button"
                class="flex-1 rounded-none border border-red-500/30 bg-red-500/20 px-4 py-3 text-sm text-red-50 disabled:opacity-50"
                :disabled="deleting"
                @click="deleteEnemy"
              >
                {{ deleting ? 'Deleting…' : 'Confirm Delete' }}
              </button>
            </div>

            <NuxtLink
              v-if="selectedEnemy.__source !== 'catalogue'"
              :to="`/worlds/${worldId}/entities/${selectedEnemy.id}`"
              class="eldra-button block rounded-none px-4 py-3 text-center text-sm font-medium"
            >
              Open Article
            </NuxtLink>

            <p
              v-else
              class="text-center text-xs uppercase tracking-[0.2em] text-[#9f9278]"
            >
              From a published Content Pack
            </p>
          </div>
        </div>
      </aside>
    </Transition>
  </div>

  <WorldSearchFallbackDrawer
    ref="fallbackDrawerRef"
    :world-id="worldId"
    @opened="clearSelectedEnemy"
  />
  </div>
</template>

<style scoped>
:deep(.markdown-content) {
  color: rgb(226 232 240);
  font-size: 15px;
  line-height: 1.9;
}

:deep(.markdown-content > :first-child) {
  margin-top: 0 !important;
}

:deep(.markdown-content > :last-child) {
  margin-bottom: 0 !important;
}

:deep(.markdown-content h1) {
  margin: 0 0 0.9rem 0;
  font-size: 1.55rem;
  line-height: 1.2;
  font-weight: 700;
  color: white;
}

:deep(.markdown-content h2) {
  margin: 1.25rem 0 0.75rem 0;
  font-size: 1.25rem;
  line-height: 1.25;
  font-weight: 700;
  color: white;
}

:deep(.markdown-content h3) {
  margin: 1rem 0 0.55rem 0;
  font-size: 1.05rem;
  line-height: 1.3;
  font-weight: 600;
  color: white;
}

:deep(.markdown-content p) {
  margin: 0.85rem 0;
}

:deep(.markdown-content strong) {
  color: white;
  font-weight: 700;
}

:deep(.markdown-content em) {
  color: rgb(241 245 249);
  font-style: italic;
}

:deep(.markdown-content ul),
:deep(.markdown-content ol) {
  margin: 1rem 0;
  padding-left: 1.35rem;
}

:deep(.markdown-content li) {
  margin: 0.35rem 0;
}

:deep(.markdown-content blockquote) {
  margin: 1rem 0;
  padding: 0.9rem 1rem;
  border-left: 4px solid rgba(56, 189, 248, 0.35);
  background: rgba(255,255,255,0.04);
  border-radius: 0.85rem;
  color: rgb(226 232 240);
  font-style: italic;
}

:deep(.markdown-content hr) {
  margin: 1.25rem 0;
  border: 0;
  border-top: 1px solid rgba(255,255,255,0.08);
}

:deep(.markdown-content table) {
  width: 100%;
  margin: 1rem 0;
  border-collapse: collapse;
  overflow: hidden;
  border-radius: 0.85rem;
}

:deep(.markdown-content th) {
  padding: 0.65rem 0.75rem;
  border: 1px solid rgba(255,255,255,0.08);
  background: rgba(255,255,255,0.05);
  color: white;
  text-align: left;
  font-weight: 600;
}

:deep(.markdown-content td) {
  padding: 0.65rem 0.75rem;
  border: 1px solid rgba(255,255,255,0.08);
  color: rgb(203 213 225);
}

:deep(.markdown-content code) {
  border: 1px solid rgba(255,255,255,0.08);
  background: rgba(255,255,255,0.04);
  border-radius: 0.4rem;
  padding: 0.15rem 0.35rem;
  font-size: 0.9em;
}

:deep(.markdown-content pre) {
  overflow-x: auto;
  border: 1px solid rgba(255,255,255,0.08);
  background: rgba(255,255,255,0.04);
  border-radius: 1rem;
  padding: 0.9rem 1rem;
}

:deep(.markdown-content pre code) {
  border: 0;
  background: transparent;
  padding: 0;
}

[data-enemies-page-shell] {
  min-width: 0;
}

[data-enemies-page-shell] > * {
  min-width: 0;
}

.enemies-roster-grid {
  display: grid;
  width: 100%;
  max-width: none;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 430px), 1fr));
  gap: 1rem;
  align-items: stretch;
}

.enemies-roster-grid > * {
  min-width: 0;
  width: 100%;
  height: 100%;
}

@media (min-width: 1536px) {
  .enemies-roster-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr));
  }
}

@media (max-width: 640px) {
  .enemies-roster-grid {
    grid-template-columns: 1fr;
  }
}


[data-enemies-page-shell][data-enemy-rail-open="true"] {
  width: auto;
}

.enemies-roster-grid {
  display: grid;
  width: 100%;
  max-width: none;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 430px), 1fr));
  gap: 1rem;
  align-items: stretch;
}

.enemies-roster-grid > *,
.enemies-roster-list > * {
  min-width: 0;
  width: 100%;
  height: 100%;
}

.enemies-roster-list {
  display: grid;
  width: 100%;
  max-width: none;
  grid-template-columns: 1fr;
  gap: 0.75rem;
  align-items: stretch;
}

.enemies-roster-list [data-enemy-card] {
  width: 100%;
}

.enemies-roster-list .eldra-card-image-well {
  min-height: 156px !important;
}

.enemies-roster-list [data-enemy-card-actions] {
  padding-top: 0.75rem;
}

.enemies-roster-list .text-\[1\.55rem\] {
  font-size: 1.25rem;
  line-height: 1.75rem;
}

@media (min-width: 1536px) {
  .enemies-roster-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr));
  }
}

@media (max-width: 640px) {
  .enemies-roster-grid,
  .enemies-roster-list {
    grid-template-columns: 1fr;
  }

  .enemies-roster-list .eldra-collection-card-body {
    grid-template-columns: 96px minmax(0, 1fr);
  }
}


.enemies-roster-list [data-enemy-card-main] {
  margin-top: 0.5rem;
}

.enemies-roster-list [data-enemy-smart-meta] {
  gap: 0.35rem;
}

.enemies-roster-list [data-enemy-smart-meta] span {
  font-size: 0.62rem;
  padding: 0.18rem 0.45rem;
  letter-spacing: 0.11em;
}

.enemies-roster-list [data-enemy-card-summary] {
  margin-top: 0.55rem;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.45rem;
}

.enemies-roster-list [data-enemy-card-actions] {
  padding-top: 0.75rem;
}
</style>

