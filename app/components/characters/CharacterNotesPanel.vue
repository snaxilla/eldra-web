<script setup lang="ts">
import { reconcileDraftField } from '~/lib/characters/live-sync'
import { CHARACTER_SHEET_INTERACTION_KEY } from './characterSheetInteractionState'
// Notes for Character Sheet V2 -- the second V1 feature rebuilt on the new
// Character Architecture, following CharacterInventoryPanel.vue's pattern.
//
// V1's Notes tab is an open-ended list of title+body cards for anything a
// table wants to remember. This is a deliberately different, smaller shape:
// six NAMED fields about the character itself. There is no V1 layout to
// preserve for this exact shape, so the layout below is new -- one field per
// labelled block, stacked, which is the natural presentation for "a short
// list of always-present fields" the same way V1's own field-by-field forms
// (the Add Item panel, the ability score editor) already look.
//
// NO ARITHMETIC, NO DERIVATION. This component is six textareas and a save.
// Nothing here reads a Rules Package, a Definition, or a catalogue entry --
// notes are the one piece of a character that resolves against nothing.
//
// ---------------------------------------------------------------------------
// SAVE ON BLUR, NOT ON EVERY KEYSTROKE
// ---------------------------------------------------------------------------
// Saving per-keystroke would mean a network write on every letter typed;
// saving only via an explicit button risks a player losing a paragraph if
// they navigate away first. Blur -- leaving the field, which a mobile
// keyboard's own "Done"/tap-away already triggers -- is the point a person
// has naturally finished a thought, and needs no debounce timer or a save
// button squeezed beside every field.
//
// ---------------------------------------------------------------------------
// PLAIN TEXT, ON PURPOSE
// ---------------------------------------------------------------------------
// No markdown, no rich text, no formatting toolbar, no @mentions -- this
// task's own scope excludes all of them. `white-space: pre-wrap` (via
// `whitespace-pre-wrap`) is the only formatting concession: it preserves the
// line breaks a player actually typed without interpreting anything.
//
// ---------------------------------------------------------------------------
// MOBILE
// ---------------------------------------------------------------------------
// Every textarea is min-h-28 (well past a comfortable tap target) with
// generous padding, one column always -- these are paragraphs, not a grid of
// short facts, so there is no two-column arrangement to break on a phone.
// Nothing here depends on hover or a pointer; blur-to-save is the same event
// a phone keyboard already fires.

import {
  CHARACTER_NOTE_FIELDS,
  CHARACTER_NOTE_FIELD_LABELS,
  CHARACTER_NOTE_FIELD_PLACEHOLDERS,
  type CharacterNoteField,
  type StoredCharacterNotes
} from '~/lib/characters/character-notes'

const props = withDefaults(defineProps<{
  notes: StoredCharacterNotes
  saving?: boolean
  errorMessage?: string
}>(), {
  saving: false,
  errorMessage: ''
})

const emit = defineEmits<{
  save: [StoredCharacterNotes]
}>()

// A local draft so typing never fights the prop the parent may re-assign
// after a save resolves. Reseeded only when the INCOMING record actually
// changes -- not on every render -- so a field mid-edit is never clobbered
// by the parent re-fetching around it.
//
// Phase 4C: the draft lives in the page's interaction state when provided
// (characterSheetInteractionState.ts), so unsaved text survives a
// desktop/companion presentation switch.
const notesState = inject(CHARACTER_SHEET_INTERACTION_KEY, null)?.notes ?? null
if (notesState && !notesState.draft) notesState.draft = { ...props.notes }
const draft: StoredCharacterNotes = notesState?.draft ?? reactive<StoredCharacterNotes>({ ...props.notes })

// When the SAVED notes change underneath the draft (another view, tab or
// account saved them), each field reconciles on its own: an untouched field
// simply follows the server; a field with an unsaved local edit that now
// disagrees with a newer saved value is NOT overwritten and NOT silently kept
// -- it is flagged so the user chooses (see `conflicts` in the template).
// `undefined` means no conflict for that field (a value, even '', is the newer saved text).
// Unsaved note text is work a GM-directed map change must not discard.
useWorkInProgressGuard(() => CHARACTER_NOTE_FIELDS.some((field) => (draft[field] ?? '') !== (props.notes[field] ?? '')))

const conflicts = reactive<Partial<Record<CharacterNoteField, string>>>({})
const hasConflict = (field: CharacterNoteField) => conflicts[field] !== undefined
const conflictFields = () => CHARACTER_NOTE_FIELDS.filter(hasConflict)

watch(
  () => props.notes,
  (value, previous) => {
    for (const field of CHARACTER_NOTE_FIELDS) {
      const result = reconcileDraftField(draft[field], previous?.[field] ?? '', value[field])
      draft[field] = result.draft
      if (result.conflict) conflicts[field] = result.conflict.remote
      else conflicts[field] = undefined
    }
  }
)

function useRemoteNote(field: CharacterNoteField) {
  draft[field] = conflicts[field] ?? ''
  conflicts[field] = undefined
}

function keepMyNote(field: CharacterNoteField) {
  conflicts[field] = undefined
  // The draft still differs from what is saved; saving it is now an explicit
  // choice, taken the normal way (leaving the field).
}

function onBlur(field: CharacterNoteField) {
  if (hasConflict(field)) return // unresolved: never overwrite the newer saved note by leaving the field
  if (draft[field] === props.notes[field]) return
  // Saving is whole-record. A DIFFERENT field that is still in conflict keeps
  // its saved value in this write rather than the local text.
  const next = { ...draft }
  for (const conflicted of conflictFields()) next[conflicted] = props.notes[conflicted]
  emit('save', next)
}
</script>

<template>
  <div class="grid gap-4">
    <p
      v-if="errorMessage"
      class="rounded-none border border-red-900 bg-red-950/40 p-3 text-sm text-red-300"
    >
      {{ errorMessage }}
    </p>

    <label
      v-for="field in CHARACTER_NOTE_FIELDS"
      :key="field"
      class="block"
    >
      <span class="mb-2 flex items-center justify-between text-xs uppercase tracking-[0.22em] text-eldra-text-faint">
        {{ CHARACTER_NOTE_FIELD_LABELS[field] }}
        <span
          v-if="saving"
          class="normal-case tracking-normal text-[10px] text-eldra-text-faint"
        >
          Saving…
        </span>
      </span>
      <textarea
        v-model="draft[field]"
        rows="4"
        class="eldra-input min-h-28 w-full whitespace-pre-wrap rounded-none px-3 py-2 text-sm leading-6 text-white"
        :placeholder="CHARACTER_NOTE_FIELD_PLACEHOLDERS[field]"
        @blur="onBlur(field)"
      />
      <p
        v-if="hasConflict(field)"
        class="mt-1 flex flex-wrap items-center gap-2 border border-amber-700/60 bg-amber-950/30 px-2 py-1 text-xs text-amber-200"
        role="status"
        data-testid="note-conflict"
      >
        <span>Changed elsewhere while you were editing.</span>
        <button type="button" class="underline" data-testid="note-conflict-use-theirs" @click.prevent="useRemoteNote(field)">Use their version</button>
        <button type="button" class="underline" data-testid="note-conflict-keep-mine" @click.prevent="keepMyNote(field)">Keep mine</button>
      </p>
    </label>
  </div>
</template>
