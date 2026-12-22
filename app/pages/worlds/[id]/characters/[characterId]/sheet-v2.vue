<script setup lang="ts">
// Character Sheet V2 route. The sheet itself is CharacterSheetView
// (components/characters/CharacterSheetView.vue) -- extracted so the World
// Map's floating sheet window renders the very same sheet. This page only
// supplies the route's ids and the world workspace layout.
import CharacterSheetView from '~/components/characters/CharacterSheetView.vue'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))
const characterId = computed(() => String(route.params.characterId || ''))
</script>

<template>
  <CharacterSheetView
    :world-id="worldId"
    :character-id="characterId"
  />
</template>
