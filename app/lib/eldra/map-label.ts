// Shared Map Label ("Text / Labels" layer) constants + pure helpers.
//
// Imported both client-side (MapLabelEditor.vue's bounds/defaults,
// WorldMapLeaflet.client.vue's zoom-scaling) and server-side
// (server/utils/map-label-validation.ts's write-time enforcement) --
// same cross-boundary sharing pattern app/lib/eldra/audience.ts and
// app/lib/eldra/map-pin-audience.ts already use (see
// server/utils/map-visibility.ts's own imports of those).
//
// Labels are a Scene Graph LayerObject like Image Overlays/Roads (see
// .github/docs/architecture/scene-graph.md, which already anticipates
// "Labels" as an Object Type) -- this module only defines the Label
// object's own Properties/Style vocabulary, never a parallel persistence
// or authorization model.

// Bundled fonts only -- no arbitrary remote font URLs. 'display' and
// 'body' reuse the two @fontsource packages app/assets/css/main.css
// already imports app-wide (Cinzel / Public Sans), so they add zero new
// dependencies. 'fantasy' (Uncial Antiqua) is the one new, small, locally
// bundled @fontsource package this feature adds -- picked specifically
// because it reads as a "hand-lettered map label" face (the brief's own
// example label is "The Whispering Woods"), which neither existing
// bundled font covers.
export type MapLabelFontFamilyId = 'display' | 'body' | 'fantasy'

export type MapLabelFontFamilyOption = {
  id: MapLabelFontFamilyId
  label: string
  cssFontFamily: string
}

export const MAP_LABEL_FONT_FAMILIES: readonly MapLabelFontFamilyOption[] = [
  { id: 'display', label: 'Display (Cinzel)', cssFontFamily: "'Cinzel', serif" },
  { id: 'body', label: 'Clean (Public Sans)', cssFontFamily: "'Public Sans', sans-serif" },
  { id: 'fantasy', label: 'Fantasy (Uncial Antiqua)', cssFontFamily: "'Uncial Antiqua', cursive" }
]

const MAP_LABEL_FONT_FAMILY_IDS: readonly string[] = MAP_LABEL_FONT_FAMILIES.map((font) => font.id)

export type MapLabelAlign = 'left' | 'center' | 'right'
const MAP_LABEL_ALIGNS: readonly MapLabelAlign[] = ['left', 'center', 'right']

export const MAP_LABEL_TEXT_MAX_LENGTH = 600

export const MAP_LABEL_FONT_SIZE_MIN = 6
export const MAP_LABEL_FONT_SIZE_MAX = 160
export const MAP_LABEL_FONT_SIZE_DEFAULT = 20

export const MAP_LABEL_ROTATION_MIN = -180
export const MAP_LABEL_ROTATION_MAX = 180

export const MAP_LABEL_LETTER_SPACING_MIN = -2
export const MAP_LABEL_LETTER_SPACING_MAX = 20

export const MAP_LABEL_HALO_WIDTH_MIN = 0
export const MAP_LABEL_HALO_WIDTH_MAX = 12

export const MAP_LABEL_OPACITY_MIN = 0
export const MAP_LABEL_OPACITY_MAX = 1

export type MapLabelStyle = {
  fontFamily: MapLabelFontFamilyId
  fontSize: number
  color: string
  bold: boolean
  italic: boolean
  align: MapLabelAlign
  rotation: number
  letterSpacing: number
  haloColor: string | null
  haloWidth: number
  opacity: number
}

// Readable-over-a-busy-map defaults without tweaking: a warm parchment
// ink color plus a dark halo wide enough to separate the glyphs from
// whatever terrain/imagery sits behind them, at a size that reads clearly
// at the authoring (reference) zoom.
export const MAP_LABEL_STYLE_DEFAULTS: MapLabelStyle = {
  fontFamily: 'display',
  fontSize: MAP_LABEL_FONT_SIZE_DEFAULT,
  color: '#f5e7bd',
  bold: false,
  italic: false,
  align: 'center',
  rotation: 0,
  letterSpacing: 0,
  haloColor: '#09111a',
  haloWidth: 3,
  opacity: 1
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, num))
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value)
}

export function isMapLabelFontFamilyId(value: unknown): value is MapLabelFontFamilyId {
  return typeof value === 'string' && MAP_LABEL_FONT_FAMILY_IDS.includes(value)
}

const DEFAULT_FONT_CSS_FAMILY = MAP_LABEL_FONT_FAMILIES.find((font) => font.id === MAP_LABEL_STYLE_DEFAULTS.fontFamily)?.cssFontFamily
  ?? "'Cinzel', serif"

export function cssFontFamilyFor(id: unknown): string {
  return MAP_LABEL_FONT_FAMILIES.find((font) => font.id === id)?.cssFontFamily || DEFAULT_FONT_CSS_FAMILY
}

// Normalizes an arbitrary style payload into a fully-populated, in-bounds
// MapLabelStyle. Numeric fields are CLAMPED into range (a slightly
// out-of-range slider value is not a client bug worth rejecting
// outright); structurally wrong fields (wrong type, an unrecognized
// font/align id, a malformed color string) fall back to the documented
// default for that field instead of being rejected -- "use sensible
// bounds and defaults" per this feature's own requirement. Text content
// has no sensible fallback and is validated separately by
// validateMapLabelText.
export function normalizeMapLabelStyle(input: unknown): MapLabelStyle {
  const style = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>

  return {
    fontFamily: isMapLabelFontFamilyId(style.fontFamily) ? style.fontFamily : MAP_LABEL_STYLE_DEFAULTS.fontFamily,
    fontSize: clampNumber(style.fontSize, MAP_LABEL_FONT_SIZE_MIN, MAP_LABEL_FONT_SIZE_MAX, MAP_LABEL_STYLE_DEFAULTS.fontSize),
    color: isHexColor(style.color) ? style.color : MAP_LABEL_STYLE_DEFAULTS.color,
    bold: style.bold === true,
    italic: style.italic === true,
    align: MAP_LABEL_ALIGNS.includes(style.align as MapLabelAlign) ? (style.align as MapLabelAlign) : MAP_LABEL_STYLE_DEFAULTS.align,
    rotation: clampNumber(style.rotation, MAP_LABEL_ROTATION_MIN, MAP_LABEL_ROTATION_MAX, MAP_LABEL_STYLE_DEFAULTS.rotation),
    letterSpacing: clampNumber(style.letterSpacing, MAP_LABEL_LETTER_SPACING_MIN, MAP_LABEL_LETTER_SPACING_MAX, MAP_LABEL_STYLE_DEFAULTS.letterSpacing),
    // `undefined` (the key was never provided at all, e.g. a brand new
    // draft before the editor ever touched Halo) means "use the default,
    // readable-without-tweaking halo" -- an explicit `null`/`''` (the
    // user turned Halo off) means "no halo," and must stay off rather
    // than reviving the default.
    haloColor: style.haloColor === undefined
      ? MAP_LABEL_STYLE_DEFAULTS.haloColor
      : (style.haloColor == null || style.haloColor === ''
          ? null
          : (isHexColor(style.haloColor) ? (style.haloColor as string) : MAP_LABEL_STYLE_DEFAULTS.haloColor)),
    haloWidth: clampNumber(style.haloWidth, MAP_LABEL_HALO_WIDTH_MIN, MAP_LABEL_HALO_WIDTH_MAX, MAP_LABEL_STYLE_DEFAULTS.haloWidth),
    opacity: clampNumber(style.opacity, MAP_LABEL_OPACITY_MIN, MAP_LABEL_OPACITY_MAX, MAP_LABEL_STYLE_DEFAULTS.opacity)
  }
}

export type MapLabelTextValidationResult =
  | { ok: true; text: string }
  | { ok: false; error: string }

// Plain text only -- literal content, never interpreted as HTML/SVG by
// any renderer (see WorldMapLeaflet.client.vue's escapeLabelHtml). Line
// breaks are preserved as real `\n` characters in the stored string, not
// pre-rendered markup -- each renderer decides how to turn a line break
// into a visual line on its own.
export function validateMapLabelText(input: unknown): MapLabelTextValidationResult {
  if (typeof input !== 'string') return { ok: false, error: 'text must be a string' }

  const text = input.replace(/\r\n/g, '\n').trim()

  if (!text) return { ok: false, error: 'text must not be empty' }
  if (text.length > MAP_LABEL_TEXT_MAX_LENGTH) {
    return { ok: false, error: `text must be ${MAP_LABEL_TEXT_MAX_LENGTH} characters or fewer` }
  }

  return { ok: true, text }
}
