// useMyCharacters -- the signed-in viewer's OWN characters in one World. Moved
// out of the World Map page (its My Character shortcut) so the phone
// navigation's My Character tab reads the same list the same way.
//
// The source is the World's existing character list, which already applies
// World read access and record visibility, narrowed to ownable character types
// whose owner is this account. Being a GM never widens it. A read that belongs
// to an earlier World or account (switched mid-request) is discarded, and a
// World or account change empties the list before anything new arrives.
import type { Ref } from 'vue'
import { OWNABLE_CHARACTER_ENTITY_TYPES, isOwnableCharacterEntityType } from '~/lib/characters/ownable-entity-types'

export type MyCharacter = { id: string, name: string, imageUrl: string | null }

type CharacterRow = {
  id: string | number
  title?: string
  entity_type?: string
  entityType?: string
  owner_account_id?: string | null
  ownerAccountId?: string | null
  imageUrl?: string | null
  image_url?: string | null
}

export function selectMyCharacters(rows: unknown, accountId: string): MyCharacter[] {
  if (!accountId) return []
  return (Array.isArray(rows) ? rows as CharacterRow[] : [])
    .filter(row => isOwnableCharacterEntityType(row?.entity_type ?? row?.entityType)
      && String(row?.owner_account_id ?? row?.ownerAccountId ?? '') === accountId)
    .map(row => ({ id: String(row.id), name: String(row.title || 'Character'), imageUrl: (row.imageUrl || row.image_url || null) as string | null }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function useMyCharacters(worldId: Ref<string>) {
  const auth = useAuth()
  const characters = ref<MyCharacter[]>([])
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
  let read = 0

  // Resolves to the list, or null when the read failed or was superseded.
  async function load(): Promise<MyCharacter[] | null> {
    const current = ++read
    const world = worldId.value
    const accountId = auth.state.value.accountId ? String(auth.state.value.accountId) : ''
    status.value = 'loading'
    try {
      const rows = await $fetch<CharacterRow[]>(`/api/worlds/${world}/entities`, {
        query: { summary: 1, type: OWNABLE_CHARACTER_ENTITY_TYPES.join(',') }
      })
      if (current !== read || world !== worldId.value) return null
      const mine = selectMyCharacters(rows, accountId)
      characters.value = mine
      status.value = 'ready'
      return mine
    } catch {
      if (current === read) status.value = 'error'
      return null
    }
  }

  function reset() {
    read += 1
    characters.value = []
    status.value = 'idle'
  }

  watch([worldId, () => auth.state.value.accountId], () => reset())

  return { characters, status, load, reset }
}
