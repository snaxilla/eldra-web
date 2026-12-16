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
  // Custom Pin Artwork Sizing pass -- this style's own SHARED default
  // zoom/position/trim for `artworkFileId`. Optional/omittable so every
  // pre-existing style row (saved before this pass existed) normalizes to
  // DEFAULT_ARTWORK_ADJUSTMENT at read time -- see
  // resolveMapPinMarkerArtworkAdjustment below -- and so an existing pin
  // referencing this style renders byte-identically to before until a GM
  // actually touches these controls. Pins inheriting this style (i.e. with
  // no per-pin `artworkAdjustment` override of their own) pick up any
  // future change here live -- see that resolver's own header for the
  // override-vs-inherit precedence.
  artworkAdjustment?: MapPinArtworkAdjustment
}

// Custom Pin Artwork Sizing pass -- ONE shape, used both for a Marker
// Style's own shared default (always present after normalization, never
// optional at that point) and for a pin's OWN override (optional; a
// MISSING/null value there means "inherit the style's shared default,"
// a real value means "this pin's own adjustment, independent of the
// style"). Values are always finite numbers/a boolean -- never NaN/
// Infinity -- enforced by validateArtworkAdjustment below at every write
// path (both the shared-style PATCH and the per-pin create/update).
//
// COORDINATE CONVENTION (the one place this is defined; every renderer/
// editor/doc should point back here rather than re-describing it):
// - `zoom` is a PERCENTAGE where 100 reproduces today's existing
//   "contain-fit, centered" behavior exactly (the pre-this-pass default).
//   Below 100 shrinks the artwork within the inner box; above 100
//   magnifies it, clipped to the box (see map-pin-render.ts). Bounded to
//   [ARTWORK_ZOOM_MIN, ARTWORK_ZOOM_MAX].
// - `offsetX`/`offsetY` are PERCENTAGES of the inner symbol box's own
//   width/height (NOT the map's world x/y coordinate system, and NOT raw
//   pixels -- those stay meaningful regardless of the box's actual
//   on-screen size at any zoom level). Positive `offsetX` shifts the
//   artwork right; positive `offsetY` shifts it down -- ordinary
//   screen/SVG axis convention. Bounded to
//   [ARTWORK_OFFSET_MIN, ARTWORK_OFFSET_MAX] each.
// - Zoom is applied FIRST, anchored on the inner box's own center;
//   position is applied SECOND, as a plain translation on top of that --
//   see map-pin-render.ts's buildMapPinSvgInner for the exact transform
//   order this produces, and why the order matters (zooming around a
//   point that has already been shifted off-center would not be the same
//   operation as shifting a zoomed result).
// - `trim` trims fully-transparent padding from the SOURCE artwork (by
//   alpha channel, never by visible color) BEFORE the zoom/position fit
//   above is computed -- see server/utils/image-alpha-trim.ts.
// - `area` picks which region of the pin artwork is clipped/fit into:
//   'box' (the pre-this-pass small rectangular glyph box, kept as the
//   default so every pin/style saved before this field existed renders
//   byte-identically -- "Preserve existing saved artwork framing on
//   rollout") or 'full' (the ENTIRE interior of the pin silhouette,
//   inset only enough to clear the border -- see map-pin-render.ts's
//   PIN_FULL_ARTWORK_BOX/buildArtworkClipShape). Zoom/offset/frame all
//   apply relative to whichever area is selected.
// - `frame` is the CSS object-fit equivalent for how artwork fills its
//   area: 'fit' (contain -- the whole image is visible, same as every
//   pin before this field existed) or 'fill' (cover -- the image covers
//   the area's bounds proportionally, clipping any excess). Never
//   stretches either way.
export type MapPinArtworkArea = 'box' | 'full'
export type MapPinArtworkFrame = 'fit' | 'fill'

export type MapPinArtworkAdjustment = {
  zoom: number
  offsetX: number
  offsetY: number
  trim: boolean
  area: MapPinArtworkArea
  frame: MapPinArtworkFrame
}

export const ARTWORK_ZOOM_MIN = 50
export const ARTWORK_ZOOM_MAX = 300
export const ARTWORK_ZOOM_DEFAULT = 100
export const ARTWORK_OFFSET_MIN = -50
export const ARTWORK_OFFSET_MAX = 50
export const ARTWORK_AREA_DEFAULT: MapPinArtworkArea = 'box'
export const ARTWORK_FRAME_DEFAULT: MapPinArtworkFrame = 'fit'

export const DEFAULT_ARTWORK_ADJUSTMENT: MapPinArtworkAdjustment = {
  zoom: ARTWORK_ZOOM_DEFAULT,
  offsetX: 0,
  offsetY: 0,
  trim: false,
  area: ARTWORK_AREA_DEFAULT,
  frame: ARTWORK_FRAME_DEFAULT
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, num))
}

// The ONE place an incoming (client- or stored-row-) supplied adjustment
// is turned into a trusted, bounded, finite value -- used identically by
// the shared-style write path (map-pin-settings.ts) and the per-pin write
// path (map-pins.ts). Never throws: a malformed/out-of-range input
// degrades to the nearest valid value (clamped) or the default (if not
// even a finite number), the same "coerce defensively rather than reject
// the whole save" posture the rest of this module already uses for a
// hand-edited/legacy row -- a slider's own client-side bounds already
// prevent an out-of-range value in ordinary use, so this is a safety net,
// not the primary UX guard.
export function normalizeArtworkAdjustment(value: unknown): MapPinArtworkAdjustment {
  const row = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    zoom: clampFinite(row.zoom, ARTWORK_ZOOM_MIN, ARTWORK_ZOOM_MAX, ARTWORK_ZOOM_DEFAULT),
    offsetX: clampFinite(row.offsetX, ARTWORK_OFFSET_MIN, ARTWORK_OFFSET_MAX, 0),
    offsetY: clampFinite(row.offsetY, ARTWORK_OFFSET_MIN, ARTWORK_OFFSET_MAX, 0),
    trim: row.trim === true,
    // Anything other than the one other recognized value degrades to the
    // pre-this-pass default ('box'/'fit') rather than being rejected --
    // same defensive-coerce posture as every other field here, and what
    // keeps a hand-edited/legacy/malformed row rendering exactly as it
    // did before these two fields existed.
    area: row.area === 'full' ? 'full' : ARTWORK_AREA_DEFAULT,
    frame: row.frame === 'fill' ? 'fill' : ARTWORK_FRAME_DEFAULT
  }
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
      if (entry.artworkAdjustment !== undefined && (typeof entry.artworkAdjustment !== 'object' || entry.artworkAdjustment === null)) {
        throw new MapPinSettingsValidationError('artworkAdjustment must be an object or omitted')
      }
    }).map((option) => {
      const artworkFileId = typeof option.artworkFileId === 'string' ? option.artworkFileId.trim() : option.artworkFileId
      const previousArtworkFileId = current.markerStyles.find((row) => row.id === option.id)?.artworkFileId ?? undefined
      // "Switching artwork clears any existing adjustment rather than
      // silently carrying it over to unrelated artwork" -- see
      // MapPinArtworkAdjustment's own header. Only resets when the file id
      // actually CHANGES (not merely re-saved unchanged), and only when the
      // caller did not explicitly supply its own artworkAdjustment in this
      // same patch (an explicit value in the same request wins).
      const artworkChanged = (previousArtworkFileId || null) !== (artworkFileId || null)
      const artworkAdjustment = option.artworkAdjustment !== undefined
        ? normalizeArtworkAdjustment(option.artworkAdjustment)
        : artworkChanged
          ? undefined
          : option.artworkAdjustment
      return {
        ...option,
        artworkFileId: artworkFileId || undefined,
        artworkAdjustment
      }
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

// Resolves the EFFECTIVE artwork adjustment for a pin: its own override if
// present, else the Marker Style's shared default, else the plain default
// -- this precedence ("pin override wins, else inherit the style, else the
// baseline") is the one place this chain is expressed; every call site
// (settings preview, pin editor preview, map renderer) must go through
// this function rather than re-deriving the chain itself, so a future
// change to the precedence only has one place to make it.
export function resolveMapPinMarkerArtworkAdjustment(
  markerStyles: readonly MapPinMarkerStyleOption[],
  storedIcon: unknown,
  pinOverride?: MapPinArtworkAdjustment | null
): MapPinArtworkAdjustment {
  if (pinOverride) return normalizeArtworkAdjustment(pinOverride)
  const id = typeof storedIcon === 'string' ? storedIcon : ''
  const style = findMapPinOption(markerStyles, id)
  if (style?.artworkAdjustment) return normalizeArtworkAdjustment(style.artworkAdjustment)
  return DEFAULT_ARTWORK_ADJUSTMENT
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
