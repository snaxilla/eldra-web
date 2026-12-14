// Map Pin Configuration pass -- "Dungeon," "Castle," and the current
// colors/icons become per-World EDITABLE starting options rather than
// permanent hardcoded choices (see app/components/world/map/
// MapPinEditor.vue's previous PIN_TYPE_OPTIONS/PIN_COLORS/ICON_OPTIONS
// consts, which this module's DEFAULT_MAP_PIN_SETTINGS reproduces
// exactly, id-for-id, so no existing pin's stored pin_type/icon/color
// value stops resolving).
//
// One shared shape, used three times (Types / Marker Styles / Colors)
// rather than three bespoke ones -- each option has a stable `id` (never
// changes once created) and a `label` (freely renameable); Marker Styles
// additionally carry `icon` (a key into map-pin-icon-catalog.ts, never
// raw markup); Colors additionally carry `hex`. A pin stores the OPTION's
// `id`, never its label/icon/hex directly -- renaming a label, or
// repainting a shared Marker Style's icon or a shared Color's hex, is
// therefore a one-row edit that is immediately reflected by every pin
// already referencing that id (task SCOPE: "Prefer shared style edits
// updating those pins"), with zero per-pin migration.
//
// `retired: true` means "stop offering this for NEW selection, but every
// pin already using it keeps rendering exactly as before" -- retired
// options are never removed from the stored list, only hidden from the
// picker's add/select affordances (server/utils/map-pin-settings.ts and
// the picker UI both filter on this, independently, so a bug in one
// cannot leak a retired option into a new pin without the other also
// failing).
import { isKnownMapPinIconKey } from './map-pin-icon-catalog'

export type MapPinOptionBase = {
  id: string
  label: string
  retired?: boolean
}

export type MapPinTypeOption = MapPinOptionBase

export type MapPinMarkerStyleOption = MapPinOptionBase & {
  icon: string
  // Custom Marker Artwork pass -- an optional Directus file id for a
  // GM-supplied image (chosen from the Media Gallery) that replaces ONLY
  // the inner glyph a Marker Style draws; `icon` is NEVER cleared when
  // this is set -- it stays the fallback glyph (used if this artwork
  // fails to load, and what a GM reverts to by clearing this field) --
  // "allow switching between built-in and media artwork without
  // recreating the style" means toggling this one field, nothing else.
  // Never raw markup/URL/base64 -- always a stable file id, resolved to a
  // derivative URL at render time (map-pin-render.ts's
  // buildMapPinArtworkUrl), the same "safe declarative reference, never
  // inline content" posture `icon` itself already has.
  artworkFileId?: string | null
}

export type MapPinColorOption = MapPinOptionBase & {
  hex: string
}

export type MapPinSettings = {
  pinTypes: MapPinTypeOption[]
  markerStyles: MapPinMarkerStyleOption[]
  pinColors: MapPinColorOption[]
}

export type MapPinSettingsListKey = keyof MapPinSettings

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i

// Verbatim reproduction of MapPinEditor.vue's previous PIN_TYPE_OPTIONS
// (label/value pairs) -- `id` IS the old `value`, unchanged, so every
// existing pin's stored `pin_type` string keeps resolving to the same
// option with no data migration.
export const DEFAULT_PIN_TYPE_OPTIONS: readonly MapPinTypeOption[] = [
  { id: 'location', label: 'Location' },
  { id: 'village', label: 'Village' },
  { id: 'town', label: 'Town' },
  { id: 'city', label: 'City' },
  { id: 'capital', label: 'Capital' },
  { id: 'fortress', label: 'Fortress' },
  { id: 'outpost', label: 'Outpost' },
  { id: 'region', label: 'Region' },
  { id: 'wilderness', label: 'Wilderness' },
  { id: 'dungeon', label: 'Dungeon' },
  { id: 'ruin', label: 'Ruin' },
  { id: 'cave', label: 'Cave' },
  { id: 'temple', label: 'Temple' },
  { id: 'landmark', label: 'Landmark' },
  { id: 'district', label: 'District' },
  { id: 'building', label: 'Building' },
  { id: 'shop', label: 'Shop' },
  { id: 'tavern', label: 'Tavern' },
  { id: 'guildhall', label: 'Guildhall' },
  { id: 'residence', label: 'Residence' },
  { id: 'point_of_interest', label: 'Point of Interest' }
]

// Verbatim reproduction of the previous ICON_OPTIONS -- `id` IS the old
// `value`, and (for every default) `icon` equals `id` too, since the old
// `value` WAS the glyph key the renderer switched on directly. Existing
// pins store that same string in `map_pins.icon`.
export const DEFAULT_MARKER_STYLE_OPTIONS: readonly MapPinMarkerStyleOption[] = [
  { id: 'marker', label: 'Marker', icon: 'marker' },
  { id: 'city', label: 'City', icon: 'city' },
  { id: 'castle', label: 'Castle', icon: 'castle' },
  { id: 'tower', label: 'Tower', icon: 'tower' },
  { id: 'dungeon', label: 'Dungeon', icon: 'dungeon' },
  { id: 'temple', label: 'Temple', icon: 'temple' },
  { id: 'camp', label: 'Camp', icon: 'camp' },
  { id: 'harbor', label: 'Harbor', icon: 'harbor' },
  { id: 'ruins', label: 'Ruins', icon: 'ruins' },
  { id: 'quest', label: 'Quest', icon: 'quest' },
  { id: 'skull', label: 'Skull', icon: 'skull' },
  { id: 'book', label: 'Book', icon: 'book' }
]

// Verbatim reproduction of the previous PIN_COLORS -- `id` IS the exact
// hex string (with its leading '#'), since that hex string is exactly
// what existing pins already have stored in `map_pins.color`.
export const DEFAULT_PIN_COLOR_OPTIONS: readonly MapPinColorOption[] = [
  { id: '#3b82f6', label: 'Blue', hex: '#3b82f6' },
  { id: '#10b981', label: 'Emerald', hex: '#10b981' },
  { id: '#f59e0b', label: 'Amber', hex: '#f59e0b' },
  { id: '#ef4444', label: 'Red', hex: '#ef4444' },
  { id: '#8b5cf6', label: 'Violet', hex: '#8b5cf6' },
  { id: '#ec4899', label: 'Pink', hex: '#ec4899' },
  { id: '#06b6d4', label: 'Cyan', hex: '#06b6d4' },
  { id: '#f97316', label: 'Orange', hex: '#f97316' }
]

export const DEFAULT_MAP_PIN_SETTINGS: MapPinSettings = {
  pinTypes: DEFAULT_PIN_TYPE_OPTIONS.map((option) => ({ ...option })),
  markerStyles: DEFAULT_MARKER_STYLE_OPTIONS.map((option) => ({ ...option })),
  pinColors: DEFAULT_PIN_COLOR_OPTIONS.map((option) => ({ ...option }))
}

function normalizedLabelKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function isBlankMapPinOptionLabel(label: unknown): boolean {
  return typeof label !== 'string' || normalizedLabelKey(label) === ''
}

// Pure validation, shared by every list -- blank names and
// accounting-for-whitespace/case duplicate names are rejected the same
// way for Types, Marker Styles, and Colors (task SCOPE calls this out for
// Types specifically; applying it uniformly is simpler than three
// near-identical rules and is strictly more correct for the other two).
// `otherLabels` is every OTHER option's label in the same list (the
// option being renamed excludes its own prior label first).
export function findDuplicateLabel(label: string, otherLabels: readonly string[]): boolean {
  const key = normalizedLabelKey(label)
  return otherLabels.some((other) => normalizedLabelKey(other) === key)
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim())
}

export function normalizeHexColor(value: string): string {
  return value.trim().toLowerCase()
}

function generateMapPinOptionId(): string {
  return globalThis.crypto.randomUUID()
}

export class MapPinSettingsValidationError extends Error {}

// Validates and normalizes ONE incoming list (the client's full desired
// Types, Marker Styles, or Colors array) against the CURRENT list it is
// replacing. Every incoming entry's `id` must either already exist in
// `currentList` (editing/reordering/retiring a known option) or be
// omitted/empty (a brand-new option, for which THIS function -- never the
// client -- generates the real id). An id that names neither is rejected:
// it is not this function's job to let a client invent its own identity
// for a stable option, the same invariant server/utils/world-memberships
// .ts's `addMember` enforces for account ids.
function reconcileList<T extends MapPinOptionBase>(
  incoming: readonly Partial<T>[],
  currentList: readonly T[],
  validateExtra: (entry: Partial<T>) => void
): T[] {
  const currentIds = new Set(currentList.map((option) => option.id))
  const seenLabels: string[] = []

  return incoming.map((entry) => {
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : ''
    const isNew = rawId === ''

    if (!isNew && !currentIds.has(rawId)) {
      throw new MapPinSettingsValidationError(`Unknown option id '${rawId}'`)
    }

    const label = typeof entry.label === 'string' ? entry.label.trim() : ''
    if (isBlankMapPinOptionLabel(label)) {
      throw new MapPinSettingsValidationError('Option name cannot be blank')
    }
    if (findDuplicateLabel(label, seenLabels)) {
      throw new MapPinSettingsValidationError(`Duplicate option name '${label}'`)
    }
    seenLabels.push(label)

    validateExtra(entry)

    const id = isNew ? generateMapPinOptionId() : rawId
    return { ...entry, id, label, retired: entry.retired === true } as T
  })
}

export type MapPinSettingsPatch = Partial<{
  pinTypes: readonly Partial<MapPinTypeOption>[]
  markerStyles: readonly Partial<MapPinMarkerStyleOption>[]
  pinColors: readonly Partial<MapPinColorOption>[]
}>

// Applies a patch (one or more of the three lists, each a FULL
// replacement of that list -- add/rename/reorder/retire all expressed as
// "here is the list now") against the current settings, returning the
// next full MapPinSettings. A list key absent from the patch is carried
// over from `current` unchanged -- editing Colors never touches Types or
// Marker Styles.
export function applyMapPinSettingsPatch(current: MapPinSettings, patch: MapPinSettingsPatch): MapPinSettings {
  const next: MapPinSettings = {
    pinTypes: current.pinTypes,
    markerStyles: current.markerStyles,
    pinColors: current.pinColors
  }

  if (patch.pinTypes !== undefined) {
    next.pinTypes = reconcileList(patch.pinTypes, current.pinTypes, () => {})
  }

  if (patch.markerStyles !== undefined) {
    next.markerStyles = reconcileList(patch.markerStyles, current.markerStyles, (entry) => {
      if (!isKnownMapPinIconKey(entry.icon)) {
        throw new MapPinSettingsValidationError(`Unknown icon '${String(entry.icon)}'`)
      }
      // Shape only -- WHETHER this id actually belongs to this World (and
      // is a real, readable Directus file) needs Directus access this
      // pure module never has; that check runs in
      // server/utils/map-pin-settings.ts's saveMapPinSettings, against
      // the result of this function, before it is ever persisted.
      if (entry.artworkFileId !== undefined && entry.artworkFileId !== null && typeof entry.artworkFileId !== 'string') {
        throw new MapPinSettingsValidationError('artworkFileId must be a string, null, or omitted')
      }
    }).map((option) => {
      const artworkFileId = typeof option.artworkFileId === 'string' ? option.artworkFileId.trim() : option.artworkFileId
      return artworkFileId ? { ...option, artworkFileId } : { ...option, artworkFileId: undefined }
    })
  }

  if (patch.pinColors !== undefined) {
    next.pinColors = reconcileList(patch.pinColors, current.pinColors, (entry) => {
      if (!isValidHexColor(entry.hex)) {
        throw new MapPinSettingsValidationError(`Invalid color '${String(entry.hex)}' -- expected #rrggbb`)
      }
    }).map((option) => ({ ...option, hex: normalizeHexColor(option.hex) }))
  }

  return next
}

// Read-side lookups. Every one of these intentionally considers BOTH
// active and retired options -- a pin already using a retired option
// must keep resolving its label/icon/hex; only the picker's "offer for
// NEW selection" list (activeOptions below) excludes retired ones.
export function findMapPinOption<T extends MapPinOptionBase>(list: readonly T[], id: string | null | undefined): T | null {
  if (!id) return null
  return list.find((option) => option.id === id) ?? null
}

export function activeMapPinOptions<T extends MapPinOptionBase>(list: readonly T[]): T[] {
  return list.filter((option) => !option.retired)
}

// Resolves a stored Marker Style id to its glyph SVG, falling back to the
// id itself as a legacy glyph key (pre-Map-Pin-Configuration-pass pins
// stored the glyph key directly, with no separate style id -- the
// default Marker Styles above make id === icon for exactly this reason),
// and finally to the plain-dot default -- matching this catalog's own
// documented fallback chain.
export function resolveMapPinMarkerIconKey(markerStyles: readonly MapPinMarkerStyleOption[], storedIcon: unknown): string {
  const id = typeof storedIcon === 'string' ? storedIcon : ''
  const style = findMapPinOption(markerStyles, id)
  // Legacy/unrecognized value: the id itself was always the glyph key
  // pre-pass, and map-pin-icon-catalog.ts's own resolveMapPinIconSvg
  // already falls back to a plain dot for anything it does not recognize.
  return style ? style.icon : id
}

// Resolves a stored Marker Style id to its custom artwork file id, if any
// -- the artwork-aware sibling of resolveMapPinMarkerIconKey above, used
// the SAME way (resolved upstream of the renderer, in the World Map
// page's own pin-resolution pipeline, never inside the renderer itself).
// A legacy/unknown value (pre-pass pin, or a retired/unrecognized style
// id) has no style row to read artwork from, so it always resolves to
// null -- never a false-positive artwork reference from treating the raw
// id as anything else.
export function resolveMapPinMarkerArtworkFileId(markerStyles: readonly MapPinMarkerStyleOption[], storedIcon: unknown): string | null {
  const id = typeof storedIcon === 'string' ? storedIcon : ''
  if (!id) return null
  const style = findMapPinOption(markerStyles, id)
  return style?.artworkFileId || null
}

// Resolves a stored Color id to its hex, falling back to treating the
// stored value itself as a raw hex (pre-pass pins stored a raw hex
// directly, with no separate color id -- same reasoning as the icon
// resolver above).
export function resolveMapPinColorHex(pinColors: readonly MapPinColorOption[], storedColor: unknown): string | null {
  const id = typeof storedColor === 'string' ? storedColor : ''
  if (!id) return null
  const color = findMapPinOption(pinColors, id)
  return color ? color.hex : id
}

// Resolves a stored Marker Style id to a display label, falling back to a
// title-cased rendering of the raw value (same shape as
// resolveMapPinTypeLabel below -- see its own header) -- used wherever a
// Marker Style needs to be shown as text rather than drawn (e.g. the
// selected-pin info card), as opposed to resolveMapPinMarkerIconKey above,
// which resolves to the glyph key for actually drawing it.
export function resolveMapPinMarkerStyleLabel(markerStyles: readonly MapPinMarkerStyleOption[], storedIcon: unknown): string {
  const id = typeof storedIcon === 'string' ? storedIcon : ''
  if (!id) return 'Marker'
  const style = findMapPinOption(markerStyles, id)
  if (style) return style.label

  return id
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

// Resolves a stored Type id to a display label, falling back to a
// title-cased rendering of the raw value (pre-pass behavior -- see
// worlds/[id]/index.vue's previous `formatLocationType`), so a legacy or
// otherwise-unrecognized value still reads as a reasonable label instead
// of a blank one.
export function resolveMapPinTypeLabel(pinTypes: readonly MapPinTypeOption[], storedType: unknown): string {
  const id = typeof storedType === 'string' ? storedType : ''
  if (!id) return ''
  const type = findMapPinOption(pinTypes, id)
  if (type) return type.label

  return id
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}
