<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import { Node, mergeAttributes } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import Link from '@tiptap/extension-link'
import TextAlign from '@tiptap/extension-text-align'
import Highlight from '@tiptap/extension-highlight'
import { Color } from '@tiptap/extension-color'
import { TextStyle } from '@tiptap/extension-text-style'
import Image from '@tiptap/extension-image'
import WorldMediaPicker from '~/components/world/WorldMediaPicker.vue'
import Placeholder from '@tiptap/extension-placeholder'
import {
  RESTRICTED_BLOCK_ACCOUNT_IDS_ATTR,
  RESTRICTED_BLOCK_ATTR,
  RESTRICTED_BLOCK_MODE_ATTR,
  type RestrictedBlockAudienceMode
} from '~/lib/eldra/restricted-block'

type AudienceMember = { accountId: string; displayName: string; role: string }

type MentionEntity = {
  id: string | number
  title: string
  slug?: string
  entity_type?: string
  entityType?: string
  summary?: string
}

const IMAGE_SIZE_CLASSES: Record<string, string> = {
  small: 'eldra-article-image eldra-article-image-small my-6 rounded-none border border-[rgba(201,164,90,0.28)] bg-black/20 object-contain shadow-xl',
  medium: 'eldra-article-image eldra-article-image-medium my-6 rounded-none border border-[rgba(201,164,90,0.28)] bg-black/20 object-contain shadow-xl',
  wide: 'eldra-article-image eldra-article-image-wide my-6 rounded-none border border-[rgba(201,164,90,0.28)] bg-black/20 object-contain shadow-xl',
  full: 'eldra-article-image eldra-article-image-full my-6 rounded-none border border-[rgba(201,164,90,0.28)] bg-black/20 object-contain shadow-xl',
  custom: 'eldra-article-image eldra-article-image-custom my-6 rounded-none border border-[rgba(201,164,90,0.28)] bg-black/20 object-contain shadow-xl'
}

const IMAGE_ALIGN_CLASSES: Record<string, string> = {
  left: 'mr-auto',
  center: 'mx-auto',
  right: 'ml-auto'
}

const EldraImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      size: {
        default: 'full',
        parseHTML: (element) => element.getAttribute('data-size') || 'full',
        renderHTML: (attributes) => ({
          'data-size': attributes.size || 'full'
        })
      },
      align: {
        default: 'center',
        parseHTML: (element) => element.getAttribute('data-align') || 'center',
        renderHTML: (attributes) => ({
          'data-align': attributes.align || 'center'
        })
      },
      width: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-width') || null,
        renderHTML: (attributes) => {
          const width = String(attributes.width || '').trim()
          return width ? { 'data-width': width } : {}
        }
      }
    }
  },

  renderHTML({ HTMLAttributes }) {
    const rawWidth = String(HTMLAttributes.width || HTMLAttributes['data-width'] || '').trim()
    const width = rawWidth
      ? Math.max(1, Math.min(100, Math.round((Number(rawWidth) || 0) * 10) / 10))
      : 0
    const size = width ? 'custom' : String(HTMLAttributes.size || HTMLAttributes['data-size'] || 'full')
    const align = String(HTMLAttributes.align || HTMLAttributes['data-align'] || 'center')
    const sizeClass = IMAGE_SIZE_CLASSES[size] || IMAGE_SIZE_CLASSES.full
    const alignClass = IMAGE_ALIGN_CLASSES[align] || IMAGE_ALIGN_CLASSES.center

    const attrs: Record<string, any> = {
      ...HTMLAttributes,
      'data-size': size,
      'data-align': align,
      class: `${sizeClass} ${alignClass}`.trim()
    }

    if (width) {
      attrs['data-width'] = String(width)
      attrs.style = `${attrs.style || ''}; width: ${width}%; max-width: 100%;`.trim()
    }

    delete attrs.size
    delete attrs.align
    delete attrs.width

    return ['img', mergeAttributes(attrs)]
  }
})

// Restricted Article Blocks pass. Storage/filtering contract lives in
// ~/lib/eldra/restricted-block.ts (shared with the server-side filter) --
// this Node is the ONLY place that ever produces a `<div>` in this
// editor's output, and its own schema (`content: 'paragraph+'`) is what
// lets that shared module's HTML scanner assume no nested `<div>` can
// ever occur. `isolating: true` keeps backspace/delete from silently
// merging content across the block's boundary -- removing one is an
// explicit action (the toolbar's Remove button) below, not an accidental
// keystroke.
const RestrictedBlock = Node.create({
  name: 'restrictedBlock',
  group: 'block',
  content: 'paragraph+',
  defining: true,
  isolating: true,

  addAttributes() {
    return {
      audienceMode: {
        default: 'gm-only',
        parseHTML: (element) =>
          element.getAttribute(RESTRICTED_BLOCK_MODE_ATTR) === 'specific-players' ? 'specific-players' : 'gm-only',
        renderHTML: (attributes) => ({
          [RESTRICTED_BLOCK_MODE_ATTR]: attributes.audienceMode === 'specific-players' ? 'specific-players' : 'gm-only'
        })
      },
      accountIds: {
        default: [] as string[],
        parseHTML: (element) =>
          String(element.getAttribute(RESTRICTED_BLOCK_ACCOUNT_IDS_ATTR) || '')
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean),
        renderHTML: (attributes) => ({
          [RESTRICTED_BLOCK_ACCOUNT_IDS_ATTR]: Array.isArray(attributes.accountIds) ? attributes.accountIds.join(',') : ''
        })
      }
    }
  },

  parseHTML() {
    return [{ tag: `div[${RESTRICTED_BLOCK_ATTR}="true"]` }]
  },

  renderHTML({ HTMLAttributes, node }) {
    const accountIds = Array.isArray(node.attrs.accountIds) ? node.attrs.accountIds : []
    const label = node.attrs.audienceMode === 'specific-players'
      ? `Restricted -- ${accountIds.length} Player${accountIds.length === 1 ? '' : 's'}`
      : 'Restricted -- GM Only'

    return ['div', mergeAttributes(HTMLAttributes, {
      [RESTRICTED_BLOCK_ATTR]: 'true',
      'data-eldra-restricted-block-label': label,
      class: 'eldra-restricted-block'
    }), 0]
  }
})

const props = withDefaults(defineProps<{
  modelValue: string
  worldId?: string | number
  articleTheme?: string
  // Restricted Article Blocks pass -- gates the Insert button AND the
  // audience-editing controls (mode buttons, member checklist, Remove).
  // See ~/lib/eldra/world-article-audience-eligibility.ts's own header
  // for why this is narrower than whatever let the caller reach this
  // editor at all.
  canManageRestrictedBlockAudience?: boolean
  worldMembers?: AudienceMember[]
}>(), {
  worldId: '',
  articleTheme: 'codex',
  canManageRestrictedBlockAudience: false,
  worldMembers: () => []
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const normalizedArticleTheme = computed(() => {
  const key = String(props.articleTheme || 'codex').trim().toLowerCase()
  return ['codex', 'parchment', 'statblock'].includes(key) ? key : 'codex'
})

const editorSurfaceClass = computed(() => [
  'rounded-none border shadow-[inset_0_0_40px_rgba(0,0,0,0.24)]',
  `eldra-editor-surface-${normalizedArticleTheme.value}`
])

const allMentionEntities = ref<MentionEntity[]>([])
const mentionQuery = ref('')
const mentionRange = ref<{ from: number; to: number } | null>(null)
const mentionMenuOpen = ref(false)
const activeMentionIndex = ref(0)
const loadingMentions = ref(false)

function cleanText(value: any) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalized(value: any) {
  return cleanText(value)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function entityTypeLabel(entity: MentionEntity) {
  return cleanText(entity.entityType || entity.entity_type || 'entity')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

function entityTitle(entity: MentionEntity) {
  return cleanText(entity.title || `Entity ${entity.id}`)
}

async function loadMentionEntities() {
  const worldId = cleanText(props.worldId)
  allMentionEntities.value = []

  if (!worldId) return

  loadingMentions.value = true

  try {
    const response: any = await $fetch(`/api/worlds/${worldId}/mentions/search`)
    const list = Array.isArray(response?.mentions) ? response.mentions : []

    allMentionEntities.value = list
      .map((entity: any) => ({
        id: entity.id,
        title: cleanText(entity.title || entity.name || ''),
        slug: cleanText(entity.slug || ''),
        entity_type: cleanText(entity.entity_type || entity.entityType || 'entity'),
        entityType: cleanText(entity.entityType || entity.entity_type || 'entity'),
        summary: cleanText(entity.summary || entity.preview_text || '')
      }))
      .filter((entity: MentionEntity) => entity.id && entity.title)
      .sort((a: MentionEntity, b: MentionEntity) => entityTitle(a).localeCompare(entityTitle(b)))
  } catch (error) {
    console.error('[EldraRichTextEditor] failed to load mention suggestions', error)
    allMentionEntities.value = []
  } finally {
    loadingMentions.value = false
  }
}

watch(
  () => props.worldId,
  () => loadMentionEntities(),
  { immediate: true }
)

const filteredMentionEntities = computed(() => {
  const query = normalized(mentionQuery.value)
  const list = allMentionEntities.value || []

  if (!mentionMenuOpen.value) return []

  const filtered = !query
    ? list
    : list.filter((entity) => {
        const haystack = [
          entity.title,
          entity.slug,
          entity.entity_type,
          entity.entityType,
          entity.summary
        ].map(normalized).join(' ')

        return haystack.includes(query)
      })

  return filtered.slice(0, 8)
})

const showMentionMenu = computed(() =>
  mentionMenuOpen.value && filteredMentionEntities.value.length > 0
)

function closeMentionMenu() {
  mentionMenuOpen.value = false
  mentionQuery.value = ''
  mentionRange.value = null
  activeMentionIndex.value = 0
}

function triggerBoundaryAllowsMention(value: string, index: number) {
  if (index <= 0) return true

  const before = value[index - 1] || ''

  return /\s/.test(before) || ['(', '[', '{', ',', '.', ';', ':', '"', "'"].includes(before)
}

function refreshMentionMenu() {
  const instance = editor.value
  if (!instance) return closeMentionMenu()

  const { state } = instance
  const selection: any = state.selection

  if (!selection?.empty) return closeMentionMenu()

  const $from = selection.$from
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '\n')

  let triggerStart = -1
  let query = ''

  const bracketStart = textBefore.lastIndexOf('@[')

  if (bracketStart !== -1) {
    const candidate = textBefore.slice(bracketStart + 2)

    if (
      candidate.length <= 80 &&
      !candidate.includes(']') &&
      !candidate.includes('\n') &&
      triggerBoundaryAllowsMention(textBefore, bracketStart)
    ) {
      triggerStart = bracketStart
      query = candidate
    }
  }

  if (triggerStart === -1) {
    const atStart = textBefore.lastIndexOf('@')

    if (atStart !== -1) {
      const candidate = textBefore.slice(atStart + 1)

      if (
        candidate.length <= 80 &&
        !candidate.includes('@') &&
        !candidate.includes('[') &&
        !candidate.includes(']') &&
        !candidate.includes('\n') &&
        triggerBoundaryAllowsMention(textBefore, atStart)
      ) {
        triggerStart = atStart
        query = candidate
      }
    }
  }

  if (triggerStart === -1) return closeMentionMenu()

  mentionQuery.value = query
  mentionRange.value = {
    from: $from.pos - (textBefore.length - triggerStart),
    to: $from.pos
  }

  mentionMenuOpen.value = true
  activeMentionIndex.value = Math.min(activeMentionIndex.value, Math.max(filteredMentionEntities.value.length - 1, 0))
}

function insertMention(entity: MentionEntity | null = filteredMentionEntities.value[activeMentionIndex.value] || null) {
  const instance = editor.value
  const range = mentionRange.value

  if (!instance || !range || !entity) return

  const title = entityTitle(entity)
  if (!title) return

  instance
    .chain()
    .focus()
    .deleteRange(range)
    .insertContent(`@[${title}] `)
    .run()

  closeMentionMenu()

  nextTick(() => {
    instance.commands.focus()
  })
}

function handleMentionKeydown(event: KeyboardEvent) {
  if (!showMentionMenu.value) return false

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeMentionIndex.value = (activeMentionIndex.value + 1) % filteredMentionEntities.value.length
    return true
  }

  if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeMentionIndex.value =
      (activeMentionIndex.value - 1 + filteredMentionEntities.value.length) % filteredMentionEntities.value.length
    return true
  }

  if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault()
    insertMention()
    return true
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    closeMentionMenu()
    return true
  }

  return false
}

const editor = useEditor({
  content: props.modelValue || '',
  extensions: [
    StarterKit,
    TextStyle,
    Color,
    Underline,
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true
    }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Highlight.configure({ multicolor: false }),
    EldraImage.configure({
      allowBase64: false
    }),
    // `Node.create(...)`'s own return type (`Node<any, any>`) does not
    // structurally satisfy this array's inferred `AnyExtension` element
    // type under this tiptap version's generics -- a type-only mismatch
    // (Tiptap's runtime schema resolution does not care), same tolerance
    // for a narrow `any` at an awkward library boundary as elsewhere in
    // this codebase (see CLAUDE.md's "Loose typing at the Directus
    // boundary").
    RestrictedBlock as any,
    Placeholder.configure({ placeholder: 'Write your article here. Type @ to mention something in this world...' })
  ],
  editorProps: {
    attributes: {
      class: 'eldra-editor-prosemirror min-h-[620px] px-7 py-7 text-[16px] leading-8 text-[#f5e7bd] outline-none'
    },
    handleKeyDown(_view, event) {
      return handleMentionKeydown(event)
    }
  },
  onUpdate({ editor }) {
    emit('update:modelValue', editor.getHTML())
    refreshMentionMenu()
  },
  onSelectionUpdate() {
    refreshMentionMenu()
  },
  onBlur() {
    window.setTimeout(() => {
      closeMentionMenu()
    }, 180)
  }
})

watch(
  () => props.modelValue,
  (value) => {
    if (!editor.value) return
    if (editor.value.getHTML() === value) return
    editor.value.commands.setContent(value || '')
  }
)

onBeforeUnmount(() => editor.value?.destroy())

const mediaPickerOpen = ref(false)

function openMediaPicker() {
  mediaPickerOpen.value = true
}

function insertImageFromMedia(file: any) {
  const src = String(file?.url || '').trim()
  if (!src || !editor.value) return

  const existing = editor.value.getAttributes('image') || {}
  const replacingImage = editor.value.isActive('image')

  ;(editor.value as any)
    .chain()
    .focus()
    .setImage({
      src,
      alt: String(file?.title || file?.filename || existing.alt || ''),
      title: String(existing.title || ''),
      size: String(existing.size || 'full'),
      align: String(existing.align || 'center'),
      width: existing.width || null
    })
    .run()

  if (replacingImage) {
    editor.value.commands.updateAttributes('image', {
      size: String(existing.size || 'full'),
      align: String(existing.align || 'center'),
      width: existing.width || null
    })
  }

  mediaPickerOpen.value = false
}

function imageAttrs() {
  return editor.value?.getAttributes('image') || {}
}

function imageButtonClass(name: string, value: string) {
  return imageAttrs()?.[name] === value
    ? 'eldra-selected-glow border-[rgba(251,191,36,0.85)] bg-[rgba(201,164,90,0.20)] text-[#fff7df]'
    : ''
}

function setImageSize(size: 'small' | 'medium' | 'wide' | 'full') {
  if (!editor.value?.isActive('image')) return

  editor.value.commands.updateAttributes('image', {
    size,
    width: null
  })
}

function imageWidthPercent() {
  const raw = Number(imageAttrs()?.width || 0)
  return raw ? Math.max(1, Math.min(100, Math.round(raw * 10) / 10)) : 100
}

function imageWidthLabel() {
  const value = imageWidthPercent()
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`
}

function setImageWidth(value: any) {
  if (!editor.value?.isActive('image')) return

  const width = Math.max(1, Math.min(100, Math.round((Number(value) || 100) * 10) / 10))

  editor.value.commands.updateAttributes('image', {
    size: 'custom',
    width
  })
}

function nudgeImageWidth(delta: number) {
  setImageWidth(imageWidthPercent() + delta)
}

function resetImageWidth() {
  if (!editor.value?.isActive('image')) return

  editor.value.commands.updateAttributes('image', {
    size: 'full',
    width: null
  })
}

function setImageAlign(align: 'left' | 'center' | 'right') {
  if (!editor.value?.isActive('image')) return

  editor.value.commands.updateAttributes('image', {
    align
  })
}

function editImageCaption() {
  if (!editor.value?.isActive('image')) return

  const attrs = imageAttrs()
  const current = String(attrs.title || '')
  const caption = window.prompt('Image caption/title', current)

  if (caption === null) return

  editor.value.commands.updateAttributes('image', {
    title: caption.trim()
  })
}

function editImageAltText() {
  if (!editor.value?.isActive('image')) return

  const attrs = imageAttrs()
  const current = String(attrs.alt || '')
  const alt = window.prompt('Image alt text', current)

  if (alt === null) return

  editor.value.commands.updateAttributes('image', {
    alt: alt.trim()
  })
}

function removeSelectedImage() {
  if (!editor.value?.isActive('image')) return
  editor.value.chain().focus().deleteSelection().run()
}

function restrictedBlockAttrs(): { audienceMode: RestrictedBlockAudienceMode; accountIds: string[] } {
  const attrs = editor.value?.getAttributes('restrictedBlock') || {}
  return {
    audienceMode: attrs.audienceMode === 'specific-players' ? 'specific-players' : 'gm-only',
    accountIds: Array.isArray(attrs.accountIds) ? attrs.accountIds : []
  }
}

function restrictedAudienceButtonClass(mode: RestrictedBlockAudienceMode) {
  return restrictedBlockAttrs().audienceMode === mode
    ? 'eldra-selected-glow border-[rgba(251,191,36,0.85)] bg-[rgba(201,164,90,0.20)] text-[#fff7df]'
    : ''
}

function insertRestrictedBlock() {
  if (!editor.value) return

  editor.value
    .chain()
    .focus()
    .insertContent({
      type: 'restrictedBlock',
      attrs: { audienceMode: 'gm-only', accountIds: [] },
      content: [{ type: 'paragraph' }]
    })
    .run()
}

function setRestrictedBlockMode(mode: RestrictedBlockAudienceMode) {
  if (!editor.value?.isActive('restrictedBlock')) return

  const accountIds = mode === 'specific-players' ? restrictedBlockAttrs().accountIds : []
  editor.value.commands.updateAttributes('restrictedBlock', { audienceMode: mode, accountIds })
}

function toggleRestrictedBlockMember(accountId: string, checked: boolean) {
  if (!editor.value?.isActive('restrictedBlock')) return

  const current = restrictedBlockAttrs().accountIds
  const next = checked
    ? Array.from(new Set([...current, accountId]))
    : current.filter((id) => id !== accountId)

  editor.value.commands.updateAttributes('restrictedBlock', { audienceMode: 'specific-players', accountIds: next })
}

// No generic "delete the active node" command exists in Tiptap core --
// walks up from the selection to find the restrictedBlock ancestor and
// deletes its full range (wrapper + contents), the same direct
// state.selection/$from approach refreshMentionMenu already uses above.
function removeRestrictedBlock() {
  const instance = editor.value
  if (!instance?.isActive('restrictedBlock')) return

  const { $from } = instance.state.selection

  for (let depth = $from.depth; depth >= 0; depth--) {
    const node = $from.node(depth)

    if (node.type.name === 'restrictedBlock') {
      const pos = $from.before(depth)
      instance.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run()
      return
    }
  }
}

function chain() {
  return editor.value?.chain().focus()
}

function active(name: string, attrs?: Record<string, any>) {
  return editor.value?.isActive(name, attrs) ? 'eldra-selected-glow border-[rgba(251,191,36,0.85)] bg-[rgba(201,164,90,0.20)] text-[#fff7df]' : ''
}

const TEXT_COLOR_SWATCHES = [
  { label: 'Ink', value: '#271b10' },
  { label: 'Bone', value: '#f5e7bd' },
  { label: 'Gold', value: '#c9a45a' },
  { label: 'Crimson', value: '#7b1f1f' },
  { label: 'White', value: '#fff7df' }
]

function currentTextColor() {
  return String(editor.value?.getAttributes('textStyle')?.color || '#f5e7bd')
}

function setTextColor(value: any) {
  const color = String(value || '').trim()
  if (!color || !editor.value) return
  editor.value.chain().focus().setColor(color).run()
}

function clearTextColor() {
  if (!editor.value) return
  editor.value.chain().focus().unsetColor().run()
}

function setLink() {
  if (!editor.value) return

  const oldUrl = editor.value.getAttributes('link').href || ''
  const url = window.prompt('Link URL', oldUrl)

  if (url === null) return

  if (!url.trim()) {
    editor.value.chain().focus().extendMarkRange('link').unsetLink().run()
    return
  }

  editor.value.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run()
}

function clearFormatting() {
  chain()?.unsetAllMarks().clearNodes().run()
}

function buttonClass(name?: string, attrs?: Record<string, any>) {
  return [
    'eldra-editor-button rounded-none border px-3 py-1.5 text-sm transition',
    name ? active(name, attrs) : ''
  ]
}
</script>

<template>
  <div class="eldra-rich-editor eldra-ornate-panel eldra-frame-corners rounded-none border p-4">
    <div class="flex flex-col gap-3 border-b border-[rgba(201,164,90,0.22)] pb-4">
      <div class="flex flex-wrap items-center gap-2">
        <div class="mr-1 text-[10px] uppercase tracking-[0.22em] text-[#9f9278]">
          Text
        </div>

        <button type="button" :class="buttonClass('paragraph')" @click="chain()?.setParagraph().run()">Paragraph</button>
        <button type="button" :class="buttonClass('heading', { level: 1 })" @click="chain()?.toggleHeading({ level: 1 }).run()">H1</button>
        <button type="button" :class="buttonClass('heading', { level: 2 })" @click="chain()?.toggleHeading({ level: 2 }).run()">H2</button>
        <button type="button" :class="buttonClass('heading', { level: 3 })" @click="chain()?.toggleHeading({ level: 3 }).run()">H3</button>

        <span class="mx-1 h-6 w-px bg-[rgba(201,164,90,0.22)]" />

        <button type="button" :class="buttonClass('bold')" class="font-bold" @click="chain()?.toggleBold().run()">B</button>
        <button type="button" :class="buttonClass('italic')" class="italic" @click="chain()?.toggleItalic().run()">I</button>
        <button type="button" :class="buttonClass('underline')" class="underline" @click="chain()?.toggleUnderline().run()">U</button>
        <button type="button" :class="buttonClass('strike')" class="line-through" @click="chain()?.toggleStrike().run()">S</button>
        <button type="button" :class="buttonClass('highlight')" @click="chain()?.toggleHighlight().run()">Highlight</button>

        <div
          class="flex items-center gap-2 rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.54)] px-2 py-1.5"
          title="Text color"
          @mousedown.stop
          @pointerdown.stop
          @click.stop
        >
          <span class="text-[10px] uppercase tracking-[0.2em] text-[#9f9278]">Color</span>

          <button
            v-for="swatch in TEXT_COLOR_SWATCHES"
            :key="swatch.value"
            type="button"
            class="h-5 w-5 rounded-none border border-[rgba(201,164,90,0.35)]"
            :style="{ backgroundColor: swatch.value }"
            :title="swatch.label"
            @click.stop="setTextColor(swatch.value)"
          />

          <input
            type="color"
            :value="currentTextColor()"
            class="h-6 w-8 cursor-pointer rounded-none border border-[rgba(201,164,90,0.32)] bg-transparent p-0"
            @input="setTextColor(($event.target as HTMLInputElement).value)"
          >

          <button
            type="button"
            class="text-xs text-[#f5e7bd] transition hover:text-white"
            @click.stop="clearTextColor"
          >
            Clear
          </button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="mr-1 text-[10px] uppercase tracking-[0.22em] text-[#9f9278]">
          Blocks
        </div>

        <button type="button" :class="buttonClass('bulletList')" @click="chain()?.toggleBulletList().run()">Bullets</button>
        <button type="button" :class="buttonClass('orderedList')" @click="chain()?.toggleOrderedList().run()">Numbers</button>
        <button type="button" :class="buttonClass('blockquote')" @click="chain()?.toggleBlockquote().run()">Quote</button>
        <button type="button" :class="buttonClass()" @click="chain()?.setHorizontalRule().run()">Divider</button>

        <span class="mx-1 h-6 w-px bg-[rgba(201,164,90,0.22)]" />

        <button type="button" :class="buttonClass(undefined)" @click="chain()?.setTextAlign('left').run()">Left</button>
        <button type="button" :class="buttonClass(undefined)" @click="chain()?.setTextAlign('center').run()">Center</button>
        <button type="button" :class="buttonClass(undefined)" @click="chain()?.setTextAlign('right').run()">Right</button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="mr-1 text-[10px] uppercase tracking-[0.22em] text-[#9f9278]">
          Insert
        </div>

        <button type="button" :class="buttonClass('link')" @click="setLink">Link</button>
        <button type="button" :class="buttonClass()" @click="chain()?.unsetLink().run()">Unlink</button>
        <button
          type="button"
          :class="[buttonClass('image'), 'disabled:cursor-not-allowed disabled:opacity-50']"
          :disabled="editor?.isActive('restrictedBlock')"
          :title="editor?.isActive('restrictedBlock') ? 'Images are not supported inside a Restricted Block yet' : undefined"
          @click="openMediaPicker"
        >
          {{ editor?.isActive('image') ? 'Replace Image' : 'Image' }}
        </button>

        <button
          v-if="canManageRestrictedBlockAudience"
          type="button"
          :class="buttonClass('restrictedBlock')"
          @click="insertRestrictedBlock"
        >
          Restricted Block
        </button>

        <span class="mx-1 h-6 w-px bg-[rgba(201,164,90,0.22)]" />

        <button type="button" :class="buttonClass()" @click="clearFormatting">Clear</button>
        <button type="button" :class="buttonClass()" @click="chain()?.undo().run()">Undo</button>
        <button type="button" :class="buttonClass()" @click="chain()?.redo().run()">Redo</button>

        <template v-if="editor?.isActive('image')">
          <span class="mx-1 h-6 w-px bg-[rgba(201,164,90,0.22)]" />

          <span class="text-[10px] uppercase tracking-[0.24em] text-[#9f9278]">Image</span>

          <button type="button" :class="[buttonClass(), imageButtonClass('size', 'small')]" @click="setImageSize('small')">Small</button>
          <button type="button" :class="[buttonClass(), imageButtonClass('size', 'medium')]" @click="setImageSize('medium')">Medium</button>
          <button type="button" :class="[buttonClass(), imageButtonClass('size', 'wide')]" @click="setImageSize('wide')">Wide</button>
          <button type="button" :class="[buttonClass(), imageButtonClass('size', 'full')]" @click="setImageSize('full')">Full</button>

          <button type="button" :class="[buttonClass(), imageButtonClass('align', 'left')]" @click="setImageAlign('left')">Left</button>
          <button type="button" :class="[buttonClass(), imageButtonClass('align', 'center')]" @click="setImageAlign('center')">Center</button>
          <button type="button" :class="[buttonClass(), imageButtonClass('align', 'right')]" @click="setImageAlign('right')">Right</button>

          <div
            class="flex items-center gap-2 rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.54)] px-3 py-1.5"
            @mousedown.stop
            @pointerdown.stop
            @click.stop
          >
            <button type="button" class="text-sm text-[#f5e7bd] hover:text-white" @click.stop="nudgeImageWidth(-1)">−</button>
            <input
              type="range"
              min="1"
              max="100"
              step="0.5"
              :value="imageWidthPercent()"
              class="eldra-image-width-slider h-1 w-40 accent-[#c9a45a]"
              @mousedown.stop
              @pointerdown.stop
              @click.stop
              @input="setImageWidth(($event.target as HTMLInputElement).value)"
            >
            <button type="button" class="text-sm text-[#f5e7bd] hover:text-white" @click.stop="nudgeImageWidth(1)">+</button>
            <span class="min-w-12 text-right text-xs text-[#9f9278]">{{ imageWidthLabel() }}</span>
          </div>

          <button type="button" :class="buttonClass()" @click="resetImageWidth">Reset Width</button>
          <button type="button" :class="buttonClass()" @click="editImageCaption">Caption</button>
          <button type="button" :class="buttonClass()" @click="editImageAltText">Alt</button>
          <button type="button" :class="buttonClass()" @click="removeSelectedImage">Remove</button>
        </template>

        <template v-if="editor?.isActive('restrictedBlock') && canManageRestrictedBlockAudience">
          <span class="mx-1 h-6 w-px bg-[rgba(201,164,90,0.22)]" />

          <span class="text-[10px] uppercase tracking-[0.24em] text-[#9f9278]">Restricted Block</span>

          <button
            type="button"
            :class="[buttonClass(), restrictedAudienceButtonClass('gm-only')]"
            @click="setRestrictedBlockMode('gm-only')"
          >
            GM Only
          </button>

          <button
            type="button"
            :class="[buttonClass(), restrictedAudienceButtonClass('specific-players')]"
            @click="setRestrictedBlockMode('specific-players')"
          >
            Specific Players
          </button>

          <div
            v-if="restrictedBlockAttrs().audienceMode === 'specific-players'"
            class="flex flex-wrap items-center gap-2 rounded-none border border-[rgba(201,164,90,0.22)] bg-[rgba(20,17,12,0.54)] px-3 py-1.5"
            @mousedown.stop
            @pointerdown.stop
            @click.stop
          >
            <label
              v-for="member in worldMembers"
              :key="member.accountId"
              class="flex items-center gap-1 text-xs text-[#f5e7bd]"
            >
              <input
                type="checkbox"
                :checked="restrictedBlockAttrs().accountIds.includes(member.accountId)"
                @change="toggleRestrictedBlockMember(member.accountId, ($event.target as HTMLInputElement).checked)"
              >
              {{ member.displayName }}
            </label>

            <span v-if="!worldMembers?.length" class="text-xs text-[#9f9278]">No other world members yet.</span>
          </div>

          <button type="button" :class="buttonClass()" @click="removeRestrictedBlock">Remove</button>
        </template>

        <div class="ml-auto text-xs text-[#9f9278]">
          Type <span class="text-[#f5e7bd]">@</span> to mention a world entity.
        </div>
      </div>
    </div>

    <div class="relative mt-4">
      <EditorContent
        :editor="editor"
        :class="editorSurfaceClass"
      />

      <div
        v-if="showMentionMenu"
        class="absolute left-6 top-6 z-50 w-[360px] max-w-[calc(100%-3rem)] overflow-hidden rounded-none border border-[rgba(201,164,90,0.36)] bg-[linear-gradient(to_bottom,rgba(20,17,12,0.98),rgba(7,6,4,0.98))] shadow-2xl"
      >
        <div class="border-b border-[rgba(201,164,90,0.20)] px-3 py-2 text-[10px] uppercase tracking-[0.24em] text-[#9f9278]">
          Mention World Thing
        </div>

        <button
          v-for="(entity, index) in filteredMentionEntities"
          :key="entity.id"
          type="button"
          class="block w-full border-b border-[rgba(201,164,90,0.12)] px-3 py-2 text-left transition last:border-b-0"
          :class="index === activeMentionIndex ? 'bg-[rgba(201,164,90,0.18)]' : 'hover:bg-[rgba(201,164,90,0.10)]'"
          @mousedown.prevent="insertMention(entity)"
          @mouseenter="activeMentionIndex = index"
        >
          <div class="text-sm font-semibold text-[#fff7df]">
            {{ entityTitle(entity) }}
          </div>
          <div class="mt-0.5 flex items-center gap-2 text-xs text-[#9f9278]">
            <span>{{ entityTypeLabel(entity) }}</span>
            <span v-if="entity.slug">/ {{ entity.slug }}</span>
          </div>
        </button>
      </div>

      <div
        v-else-if="mentionMenuOpen && !loadingMentions"
        class="absolute left-6 top-6 z-50 w-[320px] rounded-none border border-[rgba(201,164,90,0.24)] bg-[rgba(12,10,7,0.98)] px-3 py-2 text-sm text-[#9f9278] shadow-2xl"
      >
        No matching entities.
      </div>
    </div>
    <WorldMediaPicker
      v-model:open="mediaPickerOpen"
      :world-id="worldId"
      title="Insert Picture from Gallery"
      select-label="Insert Image"
      @select="insertImageFromMedia"
    />
  </div>
</template>

<style scoped>
.eldra-editor-button {
  border-color: rgba(201, 164, 90, 0.28);
  background: rgba(20, 17, 12, 0.70);
  color: #f5e7bd;
}

.eldra-editor-button:hover {
  border-color: rgba(201, 164, 90, 0.55);
  background: rgba(201, 164, 90, 0.14);
  color: #fff7df;
}

:deep(.ProseMirror) {
  caret-color: #f5e7bd;
}

:deep(.ProseMirror:focus) {
  outline: none;
}

:deep(.ProseMirror p) {
  margin: 0.65rem 0;
}

:deep(.ProseMirror h1) {
  margin: 1.35rem 0 0.8rem;
  font-size: 2.2rem;
  line-height: 1.12;
  font-weight: 800;
  color: #fff7df;
}

:deep(.ProseMirror h2) {
  margin: 1.15rem 0 0.7rem;
  font-size: 1.65rem;
  line-height: 1.2;
  font-weight: 750;
  color: #fff7df;
}

:deep(.ProseMirror h3) {
  margin: 1rem 0 0.6rem;
  font-size: 1.28rem;
  line-height: 1.25;
  font-weight: 700;
  color: #fff7df;
}

:deep(.ProseMirror ul),
:deep(.ProseMirror ol) {
  margin: 0.85rem 0;
  padding-left: 1.85rem;
}

:deep(.ProseMirror li) {
  margin: 0.35rem 0;
}

:deep(.ProseMirror blockquote) {
  margin: 1rem 0;
  border-left: 3px solid rgba(201, 164, 90, 0.58);
  background: rgba(201, 164, 90, 0.08);
  padding: 0.85rem 1.05rem;
  color: #e8d9b5;
}

:deep(.ProseMirror hr) {
  margin: 1.2rem 0;
  border: 0;
  border-top: 1px solid rgba(201, 164, 90, 0.34);
}

:deep(.ProseMirror mark) {
  background: rgba(201, 164, 90, 0.28);
  color: #fff7df;
}

:deep(.ProseMirror a) {
  color: #f5e7bd;
  text-decoration: underline;
  text-decoration-color: rgba(201, 164, 90, 0.75);
  text-underline-offset: 4px;
}

:deep(.ProseMirror .is-editor-empty:first-child::before) {
  color: rgba(216, 206, 184, 0.45);
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}

:deep(.ProseMirror-selectednode) {
  outline: 2px solid rgba(201, 164, 90, 0.45);
}

:deep(.eldra-restricted-block) {
  margin: 0.85rem 0;
  border: 1px dashed rgba(251, 191, 36, 0.55);
  background: rgba(251, 191, 36, 0.06);
  padding: 0.75rem 1rem;
}

:deep(.eldra-restricted-block::before) {
  content: attr(data-eldra-restricted-block-label);
  display: block;
  margin-bottom: 0.4rem;
  font-size: 0.65rem;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: rgba(251, 191, 36, 0.85);
}

:deep(.eldra-restricted-block p) {
  margin: 0.35rem 0;
}
:deep(.eldra-article-image) {
  display: block;
  max-height: 720px;
  background: rgba(0, 0, 0, 0.28);
}

:deep(.eldra-article-image-small) {
  width: min(100%, 360px);
}

:deep(.eldra-article-image-medium) {
  width: min(100%, 640px);
}

:deep(.eldra-article-image-wide) {
  width: min(100%, 980px);
}

:deep(.eldra-article-image-full) {
  width: 100%;
}

:deep(.eldra-article-image-custom) {
  width: var(--eldra-image-width, auto);
}

.eldra-image-width-slider {
  cursor: pointer;
}

:deep(.ProseMirror-selectednode.eldra-article-image) {
  outline: 2px solid rgba(251, 191, 36, 0.9);
  outline-offset: 4px;
}


.eldra-editor-surface-codex {
  border-color: rgba(201, 164, 90, 0.24);
  background: rgba(20, 17, 12, 0.72);
}

.eldra-editor-surface-parchment {
  border-color: rgba(201, 164, 90, 0.34);
  background:
    radial-gradient(circle at 16% 8%, rgba(255, 246, 214, 0.16), transparent 22%),
    radial-gradient(circle at 80% 18%, rgba(74, 42, 18, 0.11), transparent 28%),
    linear-gradient(90deg, rgba(72, 44, 20, 0.055) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(210, 181, 125, 0.96), rgba(177, 139, 82, 0.94));
  background-size: auto, auto, 44px 44px, auto;
  color: #271b10;
  box-shadow:
    inset 0 0 0 1px rgba(255, 243, 204, 0.22),
    inset 0 0 70px rgba(64, 36, 13, 0.16);
}

.eldra-editor-surface-statblock {
  border-color: rgba(122, 45, 34, 0.48);
  border-top-width: 5px;
  border-top-color: rgba(122, 35, 30, 0.88);
  border-bottom-width: 5px;
  border-bottom-color: rgba(122, 35, 30, 0.88);
  background:
    linear-gradient(90deg, rgba(122, 35, 30, 0.08), transparent 12%, transparent 88%, rgba(122, 35, 30, 0.06)),
    linear-gradient(to bottom, rgba(209, 183, 126, 0.96), rgba(184, 149, 92, 0.95));
  color: #24170e;
  box-shadow:
    inset 0 0 0 1px rgba(255, 241, 201, 0.20),
    inset 0 0 58px rgba(70, 35, 16, 0.13);
}

.eldra-editor-surface-parchment :deep(.ProseMirror),
.eldra-editor-surface-statblock :deep(.ProseMirror) {
  color: inherit !important;
  caret-color: #271b10;
}

.eldra-editor-surface-parchment :deep(.ProseMirror h1),
.eldra-editor-surface-parchment :deep(.ProseMirror h2),
.eldra-editor-surface-parchment :deep(.ProseMirror h3) {
  color: #2a1b0d;
}

.eldra-editor-surface-statblock :deep(.ProseMirror h1),
.eldra-editor-surface-statblock :deep(.ProseMirror h2),
.eldra-editor-surface-statblock :deep(.ProseMirror h3) {
  color: #651b18;
}

.eldra-editor-surface-parchment :deep(.ProseMirror a),
.eldra-editor-surface-statblock :deep(.ProseMirror a) {
  color: #5b1717;
  text-decoration-color: rgba(91, 23, 23, 0.55);
}

.eldra-editor-surface-parchment :deep(.ProseMirror blockquote),
.eldra-editor-surface-statblock :deep(.ProseMirror blockquote) {
  color: inherit;
  border-left-color: rgba(74, 48, 22, 0.42);
  background: rgba(255, 238, 186, 0.18);
}

.eldra-editor-surface-parchment :deep(.eldra-article-image),
.eldra-editor-surface-statblock :deep(.eldra-article-image) {
  border-color: rgba(74, 48, 22, 0.34);
  background: rgba(255, 238, 186, 0.18);
  box-shadow: 0 16px 38px rgba(55, 31, 11, 0.18);
}

</style>
