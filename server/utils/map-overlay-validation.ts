import { isValidOverlayGeometry, type OverlayGeometryLike } from '../../app/lib/eldra/image-overlay'
import { clampOpacity } from '../../app/lib/eldra/map-layer-stack'

// Server-side validation/normalization for the 'image-overlay' LayerObject
// type. Overlays are independently positioned, user-authored objects, so the
// generic (type-agnostic) write path must not be the only thing standing
// between a payload and the database:
//   * a media FILE REFERENCE only -- never an arbitrary URL, raw HTML or SVG.
//     Any client-supplied `imageUrl`/`url` is dropped; the read route
//     rebuilds the gated map-scoped asset URL from `imageFileId`;
//   * geometry must be a finite, positive rect (or the legacy map-wide
//     placeholder an existing overlay row still carries);
//   * opacity is clamped to [0, 1].
// Existing rows that stored `fileId` instead of `imageFileId` are accepted
// and normalized to `imageFileId`.

const FILE_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

type OverlayCandidate = {
  geometry?: OverlayGeometryLike | null
  properties?: Record<string, unknown>
  style?: Record<string, unknown>
  name?: unknown
}

export type ValidatedOverlayFields = {
  objectType: 'image-overlay'
  geometry: OverlayGeometryLike
  properties: Record<string, unknown>
  style: Record<string, unknown>
  name: string
}

export function validateAndNormalizeOverlayObject(candidate: OverlayCandidate): ValidatedOverlayFields {
  const fileId = String(candidate?.properties?.imageFileId || candidate?.properties?.fileId || '').trim()
  if (!FILE_ID.test(fileId)) {
    throw createError({ statusCode: 400, statusMessage: 'Image overlay requires a media file reference' })
  }

  if (!isValidOverlayGeometry(candidate?.geometry)) {
    throw createError({ statusCode: 400, statusMessage: 'Image overlay geometry must be a finite rectangle with positive size' })
  }

  const rawName = candidate?.name ?? candidate?.properties?.name
  const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim().slice(0, 120) : ''

  const opacity = candidate?.style?.opacity ?? candidate?.properties?.opacity
  const style = { ...(candidate?.style ?? {}) }
  if (opacity !== undefined && opacity !== null) style.opacity = clampOpacity(opacity)

  // Persist only fields this object type owns; drop url/html-ish extras.
  const properties: Record<string, unknown> = { imageFileId: fileId }
  if (name) properties.name = name

  return {
    objectType: 'image-overlay',
    geometry: candidate.geometry as OverlayGeometryLike,
    properties,
    style,
    name: name || 'Image overlay'
  }
}
