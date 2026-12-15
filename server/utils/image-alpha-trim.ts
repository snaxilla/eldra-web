// Custom Pin Artwork Sizing pass -- Transparent-Padding Trim.
//
// WHY NOT sharp's OWN `.trim()`. sharp's built-in `trim()` is a
// corner-color-similarity crop (it samples a corner pixel and strips any
// border that looks "close enough" to it) -- it has no alpha awareness at
// all, so it would happily crop into a fully-opaque WHITE image whose
// corners merely look similar to each other, which is exactly the
// regression the task calls out ("white artwork must remain intact").
// This module instead decodes the raw pixel buffer, scans ONLY the alpha
// channel for the bounding box of any non-transparent content, and crops
// to that box -- a fully-opaque image (any color, including white) has
// every pixel's alpha at 255 and so its bounding box is the whole image,
// unchanged.
import sharp from 'sharp'

const ALPHA_THRESHOLD = 10

// Crops `buffer` to the bounding box of pixels whose alpha exceeds
// ALPHA_THRESHOLD, leaving the original byte-for-byte unchanged (never
// re-encoded) when there is nothing useful to trim:
// - the image has no alpha channel at all (fully opaque by construction),
// - every pixel is already within the bounding box (nothing to crop), or
// - no pixel clears the threshold (a fully transparent image) -- trimming
//   to a 0x0 result would be an invalid image, so this is the one
//   "fail gracefully, never produce invalid dimensions" case the task
//   calls out explicitly; returning the source unchanged is the safe
//   degradation, exactly like a missing/failed artwork falling back to
//   the glyph one layer up.
export async function trimTransparentPadding(buffer: Buffer): Promise<Buffer> {
  const image = sharp(buffer)
  const metadata = await image.metadata()
  if (!metadata.hasAlpha) return buffer

  const { data, info } = await image
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width, height, channels } = info
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  for (let row = 0; row < height; row += 1) {
    const rowOffset = row * width * channels
    for (let col = 0; col < width; col += 1) {
      const alpha = data[rowOffset + col * channels + (channels - 1)] ?? 0
      if (alpha > ALPHA_THRESHOLD) {
        if (col < minX) minX = col
        if (col > maxX) maxX = col
        if (row < minY) minY = row
        if (row > maxY) maxY = row
      }
    }
  }

  // Fully transparent -- no pixel cleared the threshold.
  if (maxX < 0 || maxY < 0) return buffer

  const trimmedWidth = maxX - minX + 1
  const trimmedHeight = maxY - minY + 1
  // Already tight -- nothing to crop.
  if (minX === 0 && minY === 0 && trimmedWidth === width && trimmedHeight === height) return buffer

  return sharp(buffer)
    .extract({ left: minX, top: minY, width: trimmedWidth, height: trimmedHeight })
    .toBuffer()
}
