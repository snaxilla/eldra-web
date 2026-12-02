<script setup lang="ts">
import WorldSearchFallbackDrawer from '~/components/world/WorldSearchFallbackDrawer.vue'

definePageMeta({
  layout: 'world-workspace'
})

const route = useRoute()
const worldId = computed(() => String(route.params.id || ''))
const interactivePageRef = ref<{ clearSelection: () => void } | null>(null)
const fallbackDrawerRef = ref<{ clear: () => void } | null>(null)
</script>

<template>
  <!-- `display: contents` -- see backgrounds.vue's own identical comment. -->
  <div class="contents">
    <WorldEntityInteractivePage
      ref="interactivePageRef"
      entity-type="feat"
      page-key="feats"
      title="Feats"
      eyebrow="Feats"
      description="Browse imported feats and character-build options for this world."
      search-placeholder="Search feats..."
      empty-message="No feats have been imported yet. Use the World Importer to add feats from 5etools."
      @select="fallbackDrawerRef?.clear()"
    />
    <WorldSearchFallbackDrawer
      ref="fallbackDrawerRef"
      :world-id="worldId"
      @opened="interactivePageRef?.clearSelection()"
    />
  </div>
</template>
