import { normalizeMapLabelStyle, validateMapLabelText } from '../../app/lib/eldra/map-label'

// Server-side validation/normalization for the 'label' LayerObject type
// only -- deliberately NOT retrofitted onto image-overlay/road, which
// keep their existing (unvalidated) behavior unchanged. Called from the
// three layer-objects write routes (create/patch) whenever the candidate
// object's own `objectType` is 'label', so a malicious/buggy payload
// cannot persist unbounded style values or non-plain-text content
// through the generic, otherwise-type-agnostic Scene Layer Object write
// path.
//
// Takes the FULL candidate object (already merged with any existing
// object by the caller, for a patch) and returns the validated/
// normalized replacement fields to splice back in -- callers still own
// calling createLayerObject/updateLayerObject themselves.

export type ValidatedLabelFields = {
  objectType: 'label'
  objectSchemaVersion: '1'
  geometry: { type: 'point'; coordinates: { x: number; y: number } }
  properties: { text: string }
  style: ReturnType<typeof normalizeMapLabelStyle>
  name: string
}

function labelNameFromText(text: string): string {
  const firstLine = text.split('\n')[0] || text
  return firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine
}

type LabelObjectCandidate = {
  geometry?: { coordinates?: { x?: unknown; y?: unknown } }
  properties?: { text?: unknown }
  style?: unknown
}

export function validateAndNormalizeLabelObject(candidate: LabelObjectCandidate): ValidatedLabelFields {
  const x = Number(candidate?.geometry?.coordinates?.x)
  const y = Number(candidate?.geometry?.coordinates?.y)

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw createError({ statusCode: 400, statusMessage: 'Label geometry requires finite x/y coordinates' })
  }

  const textResult = validateMapLabelText(candidate?.properties?.text)
  if (!textResult.ok) {
    throw createError({ statusCode: 400, statusMessage: `Label ${textResult.error}` })
  }

  const style = normalizeMapLabelStyle(candidate?.style)

  return {
    objectType: 'label',
    objectSchemaVersion: '1',
    geometry: { type: 'point', coordinates: { x, y } },
    properties: { text: textResult.text },
    style,
    name: labelNameFromText(textResult.text)
  }
}
