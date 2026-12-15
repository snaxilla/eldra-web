// Custom Pin Artwork Sizing pass -- unit tests for server/utils/
// image-alpha-trim.ts's trimTransparentPadding: an alpha-channel-only
// bounding-box crop, deliberately NOT sharp's own corner-color `.trim()`
// (see that module's own header for why -- white artwork must survive).
//
// Real `sharp` is exercised throughout (not mocked), same justification
// media-thumbnails.test.ts's own header already gives: this is pure,
// deterministic, CPU-only image processing, and mocking it would only
// hide real decode/crop bugs. Every fixture here is built with sharp
// itself, kept tiny so the suite stays fast.
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { trimTransparentPadding } from '../../../server/utils/image-alpha-trim'

async function pixelAt(buffer: Buffer, x: number, y: number) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const offset = (y * info.width + x) * info.channels
  return {
    r: data[offset],
    g: data[offset + 1],
    b: data[offset + 2],
    a: data[offset + 3]
  }
}

describe('trimTransparentPadding', () => {
  it('crops to the bounding box of non-transparent content, padded by transparent pixels on all sides', async () => {
    // 20x20 fully transparent canvas with an opaque 4x4 red square at (8,8)-(11,11).
    const source = await sharp({
      create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
    })
      .composite([{
        input: await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer(),
        left: 8,
        top: 8
      }])
      .png()
      .toBuffer()

    const trimmed = await trimTransparentPadding(source)
    const metadata = await sharp(trimmed).metadata()
    expect(metadata.width).toBe(4)
    expect(metadata.height).toBe(4)

    const corner = await pixelAt(trimmed, 0, 0)
    expect(corner.r).toBe(255)
    expect(corner.a).toBe(255)
  })

  it('leaves a fully OPAQUE white image completely untouched -- never corner-color trimmed', async () => {
    const white = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } }
    }).png().toBuffer()

    const trimmed = await trimTransparentPadding(white)
    const metadata = await sharp(trimmed).metadata()
    expect(metadata.width).toBe(10)
    expect(metadata.height).toBe(10)
    expect(trimmed).toEqual(white)
  })

  it('returns the original buffer unchanged for a fully transparent image, never an invalid/zero-dimension result', async () => {
    const empty = await sharp({
      create: { width: 12, height: 12, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
    }).png().toBuffer()

    const trimmed = await trimTransparentPadding(empty)
    const metadata = await sharp(trimmed).metadata()
    expect(metadata.width).toBe(12)
    expect(metadata.height).toBe(12)
    expect(trimmed).toEqual(empty)
  })

  it('returns the original buffer unchanged when the content already fills the whole canvas (nothing to crop)', async () => {
    const full = await sharp({
      create: { width: 6, height: 6, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } }
    }).png().toBuffer()

    const trimmed = await trimTransparentPadding(full)
    expect(trimmed).toEqual(full)
  })

  it('returns the original buffer unchanged for a source with no alpha channel at all', async () => {
    const opaque = await sharp({
      create: { width: 6, height: 6, channels: 3, background: { r: 10, g: 20, b: 30 } }
    }).jpeg().toBuffer()

    const trimmed = await trimTransparentPadding(opaque)
    expect(trimmed).toEqual(opaque)
  })
})
