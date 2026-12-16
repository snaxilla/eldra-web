<script setup lang="ts">
import WorldEntityContextDrawer from '~/components/world/WorldEntityContextDrawer.vue'
import { canEditWorldSettings } from '~/lib/eldra/world-settings-eligibility'
import {
  usePendingWorldSearchSelection,
  useWorldSearchSelectionToken,
  resolveWorldSearchSelection,
  isSearchSelectionStillCurrent,
  type ResolvedWorldSearchEntity
} from '~/composables/useWorldSearchSelection'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const router = useRouter()
const worldId = computed(() => String(route.params.id || ''))
const mode = useState<'play' | 'build'>('world-workspace-mode', () => 'play')
const { state: authState } = useAuth()

const search = ref('')
const typeFilter = ref<'all' | 'npc' | 'npc_sheet' | 'pc'>('all')
const ownerFilter = ref<'all' | 'mine'>('all')

const showCreatePanel = ref(false)
const showEditPanel = ref(false)
const creating = ref(false)
const updating = ref(false)
const deleting = ref(false)

const createError = ref('')
const editError = ref('')
const deleteError = ref('')

const selectedCharacterId = ref<string | null>(null)
const confirmDelete = ref(false)

const presentationState = useState<{
  worldKey: string
  pageKey: string
  presentationMode: string
  backgroundFileId: string | null
  backgroundImageUrl: string | null
}>('world-page-presentation')

const presentationRefreshNonce = useState<number>('world-page-presentation-refresh-nonce', () => 0)
const presentationBusy = ref(false)
const presentationMessage = ref('')
const hiddenBgInput = ref<HTMLInputElement | null>(null)

const form = reactive({
  title: '',
  characterType: 'npc' as 'npc' | 'npc_sheet' | 'pc',
  summary: '',
  image: null as File | null,
  imagePreviewUrl: '',
  clearImage: false
})

const { data: world } = await useFetch(() => `/api/worlds/${worldId.value}`)
const canEditPageSettings = computed(() => canEditWorldSettings(world.value?.capabilities))

const {
  data: entities,
  pending,
  refresh
} = await useFetch(() => `/api/worlds/${worldId.value}/entities?summary=1&type=character,npc,npc_sheet,pc,player_character`, {
  default: () => []
})

function normalizeCharacterType(entity: any): 'npc' | 'npc_sheet' | 'pc' | 'unknown' {
  const explicit = String(entity?.character_type || '').toLowerCase()
  if (explicit === 'npc') return 'npc'
  if (explicit === 'npc_sheet') return 'npc_sheet'
  if (explicit === 'pc') return 'pc'

  const entityType = String(entity?.entity_type || '').toLowerCase()
  if (entityType === 'pc') return 'pc'
  if (entityType === 'player_character') return 'pc'
  if (entityType === 'npc_sheet') return 'npc_sheet'
  if (entityType === 'character') return 'npc'
  if (entityType === 'npc') return 'npc'

  const hasSheet = entity?.has_sheet === true || entity?.has_sheet === 1
  if (hasSheet) return 'npc_sheet'

  return 'unknown'
}

function isCharacterEntity(entity: any) {
  const entityType = String(entity?.entity_type || '').toLowerCase()
  const characterType = String(entity?.character_type || '').toLowerCase()

  return [
    'character',
    'npc',
    'npc_sheet',
    'pc',
    'player_character'
  ].includes(entityType) || [
    'npc',
    'npc_sheet',
    'pc'
  ].includes(characterType)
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

function typeLabel(type: string) {
  if (type === 'npc') return 'NPC'
  if (type === 'npc_sheet') return 'NPC+'
  if (type === 'pc') return 'PC'
  return 'Character'
}

function typeBadgeClass(type: string) {
  return 'eldra-gold-chip'
}

function goldToggleClass(active: boolean) {
  return active
    ? 'border-[rgba(201,164,90,0.58)] bg-[rgba(201,164,90,0.18)] text-[#fff7df]'
    : 'border-[rgba(201,164,90,0.24)] bg-[rgba(20,17,12,0.72)] text-[#d8ceb8] hover:bg-[rgba(201,164,90,0.10)] hover:text-[#fff7df]'
}

function imageUrlFor(entity: any) {
  if (entity?.imageUrl) return String(entity.imageUrl)
  if (entity?.image_url) return String(entity.image_url)
  if (entity?.image?.id) return `/api/assets/${entity.image.id}`
  if (typeof entity?.image === 'string' || typeof entity?.image === 'number') return `/api/assets/${entity.image}`
  return null
}

const characterEntities = computed(() => {
  const myAccountId = authState.value.accountId ? String(authState.value.accountId) : null

  return (entities.value || [])
    .filter(isCharacterEntity)
    .map((entity: any) => {
      const normalizedType = normalizeCharacterType(entity)
      const ownerAccountId = entity?.owner_account_id ?? entity?.ownerAccountId ?? null
      return {
        ...entity,
        normalizedType,
        imageUrl: imageUrlFor(entity),
        displayTitle: String(entity?.title || 'Untitled Character'),
        displaySummary: String(entity?.summary || '').trim(),
        stringId: String(entity?.id || ''),
        ownerAccountId: ownerAccountId != null ? String(ownerAccountId) : null,
        isMine: Boolean(myAccountId && ownerAccountId != null && String(ownerAccountId) === myAccountId)
      }
    })
})

const filteredCharacters = computed(() => {
  const q = search.value.trim().toLowerCase()

  return characterEntities.value
    .filter((character: any) => {
      if (typeFilter.value !== 'all' && character.normalizedType !== typeFilter.value) {
        return false
      }

      if (ownerFilter.value === 'mine' && !character.isMine) {
        return false
      }

      if (!q) return true

      return [
        character.displayTitle,
        character.displaySummary,
        character.role,
        character.entity_type,
        character.character_type
      ]
        .filter(Boolean)
        .some((value: any) => String(value).toLowerCase().includes(q))
    })
    .sort((a: any, b: any) => a.displayTitle.localeCompare(b.displayTitle))
})

const characterCounts = computed(() => {
  const list = characterEntities.value
  return {
    all: list.length,
    npc: list.filter((c: any) => c.normalizedType === 'npc').length,
    npc_sheet: list.filter((c: any) => c.normalizedType === 'npc_sheet').length,
    pc: list.filter((c: any) => c.normalizedType === 'pc').length,
    mine: list.filter((c: any) => c.isMine).length,
  }
})

const selectedCharacter = computed(() => {
  if (!selectedCharacterId.value) return null
  return characterEntities.value.find((c: any) => String(c.stringId) === String(selectedCharacterId.value)) || null
})

const selectedCharacterContextEntity = computed(() => {
  const character: any = selectedCharacter.value
  if (!character) return null

  const id = String(character?.id || character?.stringId || '').trim()
  const normalizedType = normalizeCharacterType(character)
  const title = String(character?.displayTitle || character?.title || character?.name || 'Character')
  const summary = String(character?.displaySummary || character?.summary || '').trim()
  const imageUrl = String(character?.imageUrl || imageUrlFor(character) || '').trim()
  const articleUrl = id ? `/worlds/${worldId.value}/entities/${id}` : ''
  const sheetUrl = id ? `/worlds/${worldId.value}/characters/${id}/sheet` : ''

  return {
    ...character,
    id,
    entityId: id,
    entity_id: id,
    title,
    name: title,
    label: title,
    summary,
    description: summary,
    imageUrl,
    image_url: imageUrl,
    entityType: character?.entityType || character?.entity_type || normalizedType || 'character',
    entity_type: character?.entity_type || character?.entityType || normalizedType || 'character',
    displayType: typeLabel(normalizedType),
    display_type: typeLabel(normalizedType),
    tags: Array.from(new Set([
      typeLabel(normalizedType),
      character?.entity_type,
      character?.character_type
    ].filter(Boolean))),
    url: articleUrl,
    articleUrl,
    article_url: articleUrl,
    sheetUrl,
    sheet_url: sheetUrl,
    hasSheet: normalizedType === 'pc' || normalizedType === 'npc_sheet' || character?.has_sheet === true || character?.has_sheet === 1,
    has_sheet: normalizedType === 'pc' || normalizedType === 'npc_sheet' || character?.has_sheet === true || character?.has_sheet === 1
  }
})


// The Build-mode "nothing selected" aside that used to reserve this
// space is gone -- Page Presentation now opens from the explicit
// "Customize Page" button in the header instead, independent of `mode`.
const characterDetailRailOpen = computed(() =>
  Boolean(
    selectedCharacterContextEntity.value ||
    searchSelectedEntity.value ||
    showCreatePanel.value ||
    showEditPanel.value
  )
)

const characterPageShellClass = computed(() => [
  'w-full min-w-0 p-6 transition-[margin,max-width] duration-200',
  characterDetailRailOpen.value
    ? 'mx-0 max-w-none xl:mr-[404px]'
    : 'mx-auto max-w-[1700px]'
])

function openCharacterContextArticle(entity: any = selectedCharacterContextEntity.value) {
  const id = String(entity?.id || entity?.entityId || entity?.entity_id || selectedCharacter.value?.id || '').trim()

  if (!id) return

  router.push(`/worlds/${worldId.value}/entities/${id}`)
}

watch(
  filteredCharacters,
  (list) => {
    if (!list.length && selectedCharacterId.value) {
      selectedCharacterId.value = null
      return
    }

    if (selectedCharacterId.value) {
      const stillExists = list.some((c: any) => String(c.stringId) === String(selectedCharacterId.value))
      if (!stillExists) {
        selectedCharacterId.value = null
      }
    }
  },
  { deep: true }
)

function isSelected(character: any) {
  return String(selectedCharacterId.value || '') === String(character?.stringId || character?.id || '')
}

function selectCharacter(character: any) {
  selectedCharacterId.value = String(character?.stringId || character?.id || '')
  confirmDelete.value = false
  searchSelectedEntity.value = null
}

function clearSelectedCharacter() {
  selectedCharacterId.value = null
  confirmDelete.value = false
  searchSelectedEntity.value = null
}

// World-Wide Search pass -- §5.6's shell-to-page wiring. A second local
// ref, OR'd into the drawer's entity below, so the existing
// character-driven `selectedCharacterContextEntity` computed is never
// touched. Selecting a search result clears any selected character row
// so the two never stack.
const pendingSearchSelection = usePendingWorldSearchSelection()
const searchSelectionToken = useWorldSearchSelectionToken()
const searchSelectedEntity = ref<ResolvedWorldSearchEntity | null>(null)

watch(pendingSearchSelection, async (selection) => {
  if (!selection) return

  selectedCharacterId.value = null

  const resolved = await resolveWorldSearchSelection(worldId.value, selection.result)
  if (!isSearchSelectionStillCurrent(selection.requestToken, searchSelectionToken.value)) return

  searchSelectedEntity.value = resolved
  pendingSearchSelection.value = null
}, { immediate: true })

function resetForm() {
  form.title = ''
  form.characterType = 'npc'
  form.summary = ''
  form.image = null
  form.imagePreviewUrl = ''
  form.clearImage = false
  createError.value = ''
  editError.value = ''
}

function setFormFromCharacter(character: any) {
  resetForm()
  form.title = String(character?.displayTitle || '')
  form.characterType =
    character?.normalizedType === 'pc' ? 'pc' :
    character?.normalizedType === 'npc_sheet' ? 'npc_sheet' :
    'npc'
  form.summary = String(character?.displaySummary || '')
  form.image = null
  form.imagePreviewUrl = character?.imageUrl ? String(character.imageUrl) : ''
  form.clearImage = false
}

function openCreatePanel() {
  resetForm()
  showCreatePanel.value = true
}

function closeCreatePanel() {
  showCreatePanel.value = false
  createError.value = ''
}

function openEditPanel() {
  if (!selectedCharacter.value) return
  setFormFromCharacter(selectedCharacter.value)
  showEditPanel.value = true
  confirmDelete.value = false
}

function closeEditPanel() {
  showEditPanel.value = false
  editError.value = ''
  form.image = null
  form.clearImage = false
}

function onImageChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] || null

  form.image = file
  form.clearImage = false

  if (form.imagePreviewUrl && form.imagePreviewUrl.startsWith('blob:')) {
    URL.revokeObjectURL(form.imagePreviewUrl)
  }
  form.imagePreviewUrl = ''

  if (file) {
    form.imagePreviewUrl = URL.createObjectURL(file)
  } else if (selectedCharacter.value?.imageUrl) {
    form.imagePreviewUrl = String(selectedCharacter.value.imageUrl)
  }
}

function removeCurrentImage() {
  form.image = null
  form.imagePreviewUrl = ''
  form.clearImage = true
}

async function createCharacter() {
  createError.value = ''

  if (!form.title.trim()) {
    createError.value = 'Character name is required.'
    return
  }

  creating.value = true

  try {
    const body = new FormData()
    body.append('title', form.title.trim())
    body.append('characterType', form.characterType)
    body.append('summary', form.summary.trim())

    if (form.image) {
      body.append('image', form.image)
    }

    const created = await $fetch<any>(`/api/worlds/${worldId.value}/characters/create`, {
      method: 'POST',
      body
    })

    await refresh()
    closeCreatePanel()

    if (created?.id) {
      selectedCharacterId.value = String(created.id)
    }
  } catch (error: any) {
    createError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to create character.'
  } finally {
    creating.value = false
  }
}

async function updateCharacter() {
  if (!selectedCharacter.value) return

  editError.value = ''

  if (!form.title.trim()) {
    editError.value = 'Character name is required.'
    return
  }

  updating.value = true

  try {
    const body = new FormData()
    body.append('title', form.title.trim())
    body.append('characterType', form.characterType)
    body.append('summary', form.summary.trim())
    body.append('clearImage', form.clearImage ? 'true' : 'false')

    if (form.image) {
      body.append('image', form.image)
    }

    const updated = await $fetch<any>(`/api/worlds/${worldId.value}/characters/${selectedCharacter.value.id}/update`, {
      method: 'POST',
      body
    })

    await refresh()
    closeEditPanel()

    if (updated?.id) {
      selectedCharacterId.value = String(updated.id)
    }
  } catch (error: any) {
    editError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to update character.'
  } finally {
    updating.value = false
  }
}

async function deleteCharacter() {
  if (!selectedCharacter.value) return

  deleteError.value = ''
  deleting.value = true

  try {
    const deletingId = String(selectedCharacter.value.id)
    await $fetch(`/api/worlds/${worldId.value}/characters/${deletingId}`, {
      method: 'DELETE'
    })

    await refresh()

    if (selectedCharacterId.value === deletingId) {
      selectedCharacterId.value = null
    }

    confirmDelete.value = false
    closeEditPanel()
  } catch (error: any) {
    deleteError.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to delete character.'
  } finally {
    deleting.value = false
  }
}

async function setPresentationMode(nextMode: 'immersive' | 'muted' | 'neutral') {
  presentationBusy.value = true
  presentationMessage.value = ''

  try {
    const saved = await $fetch<{
      success: boolean
      worldKey: string
      pageKey: string
      presentationMode: string
      backgroundFileId: string | null
      backgroundImageUrl: string | null
    }>(`/api/worlds/${worldId.value}/presentation/characters`, {
      method: 'POST',
      body: {
        presentationMode: nextMode,
        backgroundFileId: presentationState.value?.backgroundFileId || null
      }
    })

    presentationState.value = {
      worldKey: saved.worldKey,
      pageKey: saved.pageKey,
      presentationMode: saved.presentationMode || nextMode,
      backgroundFileId: saved.backgroundFileId || null,
      backgroundImageUrl: saved.backgroundImageUrl || (saved.backgroundFileId ? `/api/assets/${saved.backgroundFileId}` : null)
    }

    presentationRefreshNonce.value++
    presentationMessage.value = `Mode set to ${nextMode}.`
  } catch (error: any) {
    presentationMessage.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to save presentation mode.'
  } finally {
    presentationBusy.value = false
  }
}

function triggerBackgroundUpload() {
  hiddenBgInput.value?.click()
}

async function onBackgroundFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  if (!file) return

  presentationBusy.value = true
  presentationMessage.value = ''

  try {
    const formData = new FormData()
    formData.append('file', file)

    const uploaded = await $fetch<{ success: boolean; fileId: string | null; imageUrl: string | null }>(
      `/api/worlds/${worldId.value}/presentation/upload-background`,
      {
        method: 'POST',
        body: formData
      }
    )

    const saved = await $fetch<{
      success: boolean
      worldKey: string
      pageKey: string
      presentationMode: string
      backgroundFileId: string | null
      backgroundImageUrl: string | null
    }>(`/api/worlds/${worldId.value}/presentation/characters`, {
      method: 'POST',
      body: {
        presentationMode: (presentationState.value?.presentationMode || 'neutral') === 'neutral' ? 'immersive' : (presentationState.value?.presentationMode || 'immersive'),
        backgroundFileId: uploaded.fileId
      }
    })

    presentationState.value = {
      worldKey: saved.worldKey,
      pageKey: saved.pageKey,
      presentationMode: saved.presentationMode || 'immersive',
      backgroundFileId: saved.backgroundFileId || uploaded.fileId || null,
      backgroundImageUrl: saved.backgroundImageUrl || uploaded.imageUrl || null
    }

    presentationRefreshNonce.value++
    presentationMessage.value = 'Background updated.'
  } catch (error: any) {
    presentationMessage.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to upload background.'
  } finally {
    presentationBusy.value = false
    input.value = ''
  }
}

async function clearBackground() {
  presentationBusy.value = true
  presentationMessage.value = ''

  try {
    const saved = await $fetch<{
      success: boolean
      worldKey: string
      pageKey: string
      presentationMode: string
      backgroundFileId: string | null
      backgroundImageUrl: string | null
    }>(`/api/worlds/${worldId.value}/presentation/characters`, {
      method: 'POST',
      body: {
        presentationMode: presentationState.value?.presentationMode || 'neutral',
        backgroundFileId: null
      }
    })

    presentationState.value = {
      worldKey: saved.worldKey,
      pageKey: saved.pageKey,
      presentationMode: saved.presentationMode || 'neutral',
      backgroundFileId: null,
      backgroundImageUrl: null
    }

    presentationRefreshNonce.value++
    presentationMessage.value = 'Background cleared.'
  } catch (error: any) {
    presentationMessage.value =
      error?.data?.statusMessage ||
      error?.data?.message ||
      error?.message ||
      'Failed to clear background.'
  } finally {
    presentationBusy.value = false
  }
}

onBeforeUnmount(() => {
  if (form.imagePreviewUrl && form.imagePreviewUrl.startsWith('blob:')) {
    URL.revokeObjectURL(form.imagePreviewUrl)
  }
})
</script>

<template>
  <div class="h-full overflow-y-auto bg-transparent">
    <div data-character-page-shell :class="characterPageShellClass">
      <div :class="selectedCharacter ? 'pr-[380px]' : ''" class="transition-all duration-200">
        <section class="eldra-ornate-panel eldra-frame-corners eldra-corner-runes rounded-none border p-6 backdrop-blur-xl shadow-xl">
          <div class="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
            <div>
              <div class="eldra-kicker text-xs">Characters</div>
              <h1 class="eldra-title mt-2 text-3xl font-semibold">{{ world?.name || 'World' }}</h1>
              <p class="mt-2 max-w-3xl text-sm text-[#d8ceb8]">
                Browse player characters, NPCs, and sheet-enabled combatants in one roster-first view.
              </p>
            </div>

            <div class="flex flex-col gap-3 sm:flex-row">

              <NuxtLink
                :to="`/worlds/${worldId}/characters/create-v2`"
                class="rounded-none border border-[rgba(201,164,90,0.42)] bg-[rgba(201,164,90,0.14)] px-4 py-2.5 text-sm font-semibold text-[#fff7df] transition hover:bg-[rgba(201,164,90,0.22)]"
              >
                Create Character
              </NuxtLink>

              <NuxtLink
                :to="`/worlds/${worldId}/characters/builder`"
                class="rounded-none border border-[rgba(201,164,90,0.24)] px-4 py-2.5 text-sm font-semibold text-[#d8ceb8] transition hover:bg-[rgba(201,164,90,0.10)]"
              >
                Guided PC Builder
              </NuxtLink>
              <button
                type="button"
                class="eldra-button rounded-none px-4 py-2.5 text-sm font-medium"
                @click="openCreatePanel"
              >
                Add Character
              </button>

              <button
                type="button"
                class="eldra-button rounded-none px-4 py-2.5 text-sm"
                @click="refresh()"
              >
                Refresh
              </button>

              <WorldPageCustomizeButton
                :world-id="worldId"
                page-key="characters"
                title="Characters"
                :can-edit="canEditPageSettings"
                scope-note="Background and presentation mode for the Characters page. This does not affect the rest of the World."
              />
            </div>
          </div>

          <div class="mt-5 grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
            <input
              v-model="search"
              type="text"
              placeholder="Search characters..."
              class="eldra-input w-full rounded-none px-4 py-3 text-sm placeholder-[#81745e]"
            >

            <div class="flex flex-wrap gap-2">
              <button type="button" class="rounded-none border px-3 py-2 text-xs font-medium transition" :class="goldToggleClass(typeFilter === 'all')" @click="typeFilter = 'all'">All ({{ characterCounts.all }})</button>
              <button type="button" class="rounded-none border px-3 py-2 text-xs font-medium transition" :class="goldToggleClass(typeFilter === 'npc')" @click="typeFilter = 'npc'">NPCs ({{ characterCounts.npc }})</button>
              <button type="button" class="rounded-none border px-3 py-2 text-xs font-medium transition" :class="goldToggleClass(typeFilter === 'npc_sheet')" @click="typeFilter = 'npc_sheet'">NPC+ ({{ characterCounts.npc_sheet }})</button>
              <button type="button" class="rounded-none border px-3 py-2 text-xs font-medium transition" :class="goldToggleClass(typeFilter === 'pc')" @click="typeFilter = 'pc'">PCs ({{ characterCounts.pc }})</button>
              <button type="button" class="rounded-none border px-3 py-2 text-xs font-medium transition" :class="goldToggleClass(ownerFilter === 'mine')" @click="ownerFilter = ownerFilter === 'mine' ? 'all' : 'mine'">My Characters ({{ characterCounts.mine }})</button>
            </div>
          </div>
        </section>

        <section v-if="pending" class="mt-6 eldra-ornate-panel eldra-frame-corners rounded-none border p-6 text-[#d8ceb8] shadow-xl">
          Loading characters...
        </section>

        <section v-else-if="!filteredCharacters.length" class="mt-6 eldra-ornate-panel eldra-frame-corners rounded-none border p-10 text-center shadow-xl">
          <div class="text-lg font-medium text-white">No characters found</div>
          <p class="mt-2 text-sm text-[#d8ceb8]">
            Add characters manually or import supporting content, then come back here to manage the roster.
          </p>
        </section>

        <section
        v-else
        data-character-roster-grid
        class="characters-roster-grid mt-6"
      >
          <div data-character-card
            v-for="character in filteredCharacters"
            :key="character.id"
            class="eldra-ornate-card eldra-frame-corners eldra-frame-medallion eldra-corner-runes eldra-card-glyph group h-full cursor-pointer overflow-hidden rounded-none border backdrop-blur-xl transition hover:border-[rgba(201,164,90,0.62)]"
            :class="isSelected(character)
              ? 'eldra-selected-glow scale-[1.025]'
              : 'opacity-95'"
            @click="selectCharacter(character)"
          >
            <div class="eldra-collection-card-body grid min-h-[280px] grid-cols-[minmax(128px,160px)_minmax(0,1fr)]">
              <div class="eldra-image-frame border-r border-[rgba(201,164,90,0.24)] bg-black/20">
                <img v-if="character.imageUrl" :src="character.imageUrl" :alt="character.displayTitle" class="eldra-card-image-fill h-full w-full object-cover object-[center_15%]">
                <div v-else class="flex h-full w-full items-center justify-center bg-[rgba(20,17,12,0.72)] text-2xl font-semibold text-[#d8ceb8]">
                  {{ initialsFor(character.displayTitle) }}
                </div>
              </div>

              <div class="flex min-w-0 flex-col p-5">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <div class="truncate text-[1.55rem] font-semibold leading-tight text-white">
                      {{ character.displayTitle }}
                    </div>
                  </div>

                  <div class="flex shrink-0 items-center gap-1.5">
                    <span v-if="character.isMine" class="rounded-none border border-[rgba(201,164,90,0.62)] bg-[rgba(201,164,90,0.16)] px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.16em] text-[#e4d5a8]">
                      Mine
                    </span>
                    <span class="rounded-none border px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.16em]" :class="typeBadgeClass(character.normalizedType)">
                      {{ typeLabel(character.normalizedType) }}
                    </span>
                  </div>
                </div>

                <p class="mt-4 line-clamp-4 text-base leading-8 text-[#d8ceb8]">
                  {{ character.displaySummary || 'No summary yet.' }}
                </p>

                
                <div
                  data-character-card-actions
                  class="mt-auto flex flex-wrap gap-2 pt-5"
                >
                  <button
                    type="button"
                    class="rounded-none border border-[rgba(201,164,90,0.28)] bg-[rgba(201,164,90,0.10)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#fff7df] transition hover:border-[rgba(201,164,90,0.56)] hover:bg-[rgba(201,164,90,0.18)]"
                    @click.stop="selectedCharacterId = String(character.id)"
                  >
                    Details
                  </button>

                  <NuxtLink
                    :to="`/worlds/${worldId}/entities/${character.id}`"
                    class="rounded-none border border-[rgba(65,82,103,0.70)] bg-[rgba(8,17,27,0.52)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#d8ceb8] transition hover:border-[rgba(201,164,90,0.38)] hover:text-[#fff7df]"
                    @click.stop
                  >
                    Open Article
                  </NuxtLink>

                  <NuxtLink
                    :to="`/worlds/${worldId}/characters/${character.id}/sheet`"
                    class="rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(20,17,12,0.72)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#fff7df] transition hover:border-[rgba(201,164,90,0.48)]"
                    @click.stop
                  >
                    Open Sheet
                  </NuxtLink>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <WorldEntityContextDrawer
      :open="Boolean(searchSelectedEntity || selectedCharacterContextEntity)"
      :entity="searchSelectedEntity || selectedCharacterContextEntity"
      :world-id="worldId"
      :mode="mode"
      :allow-build-actions="false"
      read-more-label="Read More"
      :hide-read-more="Boolean(searchSelectedEntity?.hideReadMore)"
      @close="clearSelectedCharacter"
      @read-more="openCharacterContextArticle"
    />


    <Transition enter-from-class="translate-x-full opacity-0" enter-active-class="transition duration-200" leave-to-class="translate-x-full opacity-0" leave-active-class="transition duration-200">
      <div
        v-if="showCreatePanel"
        class="fixed right-0 top-0 z-50 h-full w-[420px] border-l border-[rgba(201,164,90,0.28)] bg-[linear-gradient(to_bottom,rgba(14,12,8,0.96),rgba(6,5,4,0.94))] shadow-2xl backdrop-blur"
      >
        <div class="flex h-full flex-col">
          <div class="flex items-center justify-between border-b border-[rgba(201,164,90,0.22)] px-5 py-4">
            <div>
              <div class="eldra-kicker text-xs">Characters</div>
              <h3 class="mt-1 text-lg font-semibold text-white">Create Character</h3>
            </div>

            <button class="text-[#b5a88d] transition hover:text-[#fff7df]" @click="closeCreatePanel">
              <UIcon name="i-lucide-x" class="h-5 w-5" />
            </button>
          </div>

          <div class="flex-1 overflow-y-auto px-5 py-5">
            <div class="space-y-5">
              <div v-if="createError" class="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                {{ createError }}
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Name</label>
                <input v-model="form.title" type="text" placeholder="e.g. Lillian Greyskull" class="w-full eldra-input rounded-none px-4 py-2.5 text-sm placeholder-[#81745e]">
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Archetype</label>
                <div class="grid grid-cols-3 gap-2">
                  <button type="button" class="rounded-none border px-3 py-2 text-sm font-medium transition" :class="goldToggleClass(form.characterType === 'npc')" @click="form.characterType = 'npc'">NPC</button>
                  <button type="button" class="rounded-none border px-3 py-2 text-sm font-medium transition" :class="goldToggleClass(form.characterType === 'npc_sheet')" @click="form.characterType = 'npc_sheet'">NPC+</button>
                  <button type="button" class="rounded-none border px-3 py-2 text-sm font-medium transition" :class="goldToggleClass(form.characterType === 'pc')" @click="form.characterType = 'pc'">PC</button>
                </div>
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Summary</label>
                <textarea v-model="form.summary" rows="5" placeholder="A quick summary for the card and overview..." class="w-full eldra-input rounded-none px-4 py-3 text-sm placeholder-[#81745e]" />
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Portrait</label>

                <div v-if="form.imagePreviewUrl" class="mb-3 overflow-hidden rounded-none border border-[rgba(201,164,90,0.24)] bg-black/20">
                  <img :src="form.imagePreviewUrl" alt="Character preview" class="h-56 w-full object-cover object-[center_15%]">
                </div>

                <input type="file" accept="image/*" class="block w-full text-sm text-[#d8ceb8] file:mr-4 file:rounded-xl file:border-0 file:bg-white/[0.08] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-white/[0.12]" @change="onImageChange">
              </div>
            </div>
          </div>

          <div class="border-t border-[rgba(201,164,90,0.22)] p-5">
            <div class="flex gap-3">
              <button type="button" class="flex-1 rounded-xl border border-white/10 bg-white/[0.05] py-2.5 text-sm text-[#d8ceb8] transition hover:bg-white/[0.08]" @click="closeCreatePanel">
                Cancel
              </button>

              <button type="button" class="flex-1 rounded-xl border border-emerald-400/25 bg-emerald-400/15 py-2.5 text-sm font-medium text-emerald-100 transition hover:bg-emerald-400/25 disabled:opacity-50" :disabled="!form.title.trim() || creating" @click="createCharacter">
                {{ creating ? 'Creating…' : 'Create Character' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <Transition enter-from-class="translate-x-full opacity-0" enter-active-class="transition duration-200" leave-to-class="translate-x-full opacity-0" leave-active-class="transition duration-200">
      <div
        v-if="showEditPanel"
        class="fixed right-0 top-0 z-50 h-full w-[420px] border-l border-[rgba(201,164,90,0.28)] bg-[linear-gradient(to_bottom,rgba(14,12,8,0.96),rgba(6,5,4,0.94))] shadow-2xl backdrop-blur"
      >
        <div class="flex h-full flex-col">
          <div class="flex items-center justify-between border-b border-[rgba(201,164,90,0.22)] px-5 py-4">
            <div>
              <div class="eldra-kicker text-xs">Characters</div>
              <h3 class="mt-1 text-lg font-semibold text-white">Edit Character</h3>
            </div>

            <button class="text-[#b5a88d] transition hover:text-[#fff7df]" @click="closeEditPanel">
              <UIcon name="i-lucide-x" class="h-5 w-5" />
            </button>
          </div>

          <div class="flex-1 overflow-y-auto px-5 py-5">
            <div class="space-y-5">
              <div v-if="editError" class="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                {{ editError }}
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Name</label>
                <input v-model="form.title" type="text" class="w-full eldra-input rounded-none px-4 py-2.5 text-sm placeholder-[#81745e]">
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Archetype</label>
                <div class="grid grid-cols-3 gap-2">
                  <button type="button" class="rounded-none border px-3 py-2 text-sm font-medium transition" :class="goldToggleClass(form.characterType === 'npc')" @click="form.characterType = 'npc'">NPC</button>
                  <button type="button" class="rounded-none border px-3 py-2 text-sm font-medium transition" :class="goldToggleClass(form.characterType === 'npc_sheet')" @click="form.characterType = 'npc_sheet'">NPC+</button>
                  <button type="button" class="rounded-none border px-3 py-2 text-sm font-medium transition" :class="goldToggleClass(form.characterType === 'pc')" @click="form.characterType = 'pc'">PC</button>
                </div>
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Summary</label>
                <textarea v-model="form.summary" rows="5" class="w-full eldra-input rounded-none px-4 py-3 text-sm placeholder-[#81745e]" />
              </div>

              <div>
                <label class="mb-1.5 block eldra-kicker text-xs">Portrait</label>

                <div v-if="form.imagePreviewUrl" class="mb-3 overflow-hidden rounded-none border border-[rgba(201,164,90,0.24)] bg-black/20">
                  <img :src="form.imagePreviewUrl" alt="Character preview" class="h-56 w-full object-cover">
                </div>

                <div class="flex gap-3">
                  <input type="file" accept="image/*" class="block w-full text-sm text-[#d8ceb8] file:mr-4 file:rounded-xl file:border-0 file:bg-white/[0.08] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-white/[0.12]" @change="onImageChange">

                  <button
                    v-if="form.imagePreviewUrl"
                    type="button"
                    class="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-2 text-sm text-red-100 transition hover:bg-red-500/20"
                    @click="removeCurrentImage"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="border-t border-[rgba(201,164,90,0.22)] p-5">
            <div class="flex gap-3">
              <button type="button" class="flex-1 rounded-xl border border-white/10 bg-white/[0.05] py-2.5 text-sm text-[#d8ceb8] transition hover:bg-white/[0.08]" @click="closeEditPanel">
                Cancel
              </button>

              <button type="button" class="flex-1 rounded-xl border border-amber-400/25 bg-amber-400/15 py-2.5 text-sm font-medium text-amber-100 transition hover:bg-amber-400/25 disabled:opacity-50" :disabled="!form.title.trim() || updating" @click="updateCharacter">
                {{ updating ? 'Saving…' : 'Save Changes' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>

[data-character-page-shell] {
  min-width: 0;
}

[data-character-page-shell] > * {
  min-width: 0;
}

.characters-roster-grid {
  display: grid;
  width: 100%;
  max-width: none;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 430px), 1fr));
  gap: 1rem;
  align-items: stretch;
}

.characters-roster-grid > * {
  min-width: 0;
  width: 100%;
  height: 100%;
}

@media (min-width: 1536px) {
  .characters-roster-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr));
  }
}

@media (max-width: 640px) {
  .characters-roster-grid {
    grid-template-columns: 1fr;
  }
}

</style>
