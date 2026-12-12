/** The two widths a preview is made at, and the only two there are. */
export const PREVIEW_SIZES = [64, 512] as const
/** One of those widths, named so a map key and a loop cannot disagree. */
export type PreviewSize = (typeof PREVIEW_SIZES)[number]

/** Browser-only derivative generation with a byte limit. An original is left as it is. */
const INPUT_LIMIT = 20 * 1024 * 1024
const PIXEL_LIMIT = 16 * 1024 * 1024
const OUTPUT_LIMIT = 2 * 1024 * 1024
const HEADER_LIMIT = 256 * 1024

function dimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    bytes.length >= 24 &&
    bytes[0] === 137 &&
    bytes[1] === 80 &&
    bytes[2] === 78 &&
    bytes[3] === 71 &&
    bytes[12] === 73 &&
    bytes[13] === 72 &&
    bytes[14] === 68 &&
    bytes[15] === 82
  ) {
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    // APNG is intentionally not converted to a still preview.
    let offset = 8
    while (offset + 12 <= Math.min(bytes.length, HEADER_LIMIT)) {
      const length = view.getUint32(offset)
      const kind = String.fromCharCode(
        ...bytes.subarray(offset + 4, offset + 8)
      )
      if (kind === 'acTL') return null
      if (kind === 'IDAT') return { width, height }
      if (length > HEADER_LIMIT || offset + 12 + length > bytes.length)
        return null
      offset += length + 12
    }
    return null
  }
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null
  let offset = 2
  while (offset + 4 <= Math.min(bytes.length, HEADER_LIMIT)) {
    if (bytes[offset] !== 255) return null
    let marker = bytes[++offset]
    while (marker === 255 && offset < bytes.length) marker = bytes[++offset]
    // The header ended mid-marker: there is nothing to read.
    if (marker === undefined) return null
    offset++
    if (marker === 217 || marker === 218) return null
    if (offset + 2 > bytes.length) return null
    const length = view.getUint16(offset)
    if (length < 2 || offset + length > bytes.length) return null
    if ([192, 193, 194].includes(marker) && length >= 7)
      return {
        height: view.getUint16(offset + 3),
        width: view.getUint16(offset + 5)
      }
    offset += length
  }
  return null
}

export function eligibleImage(
  bytes: Uint8Array,
  mime: string,
  claimedSize: number
): boolean {
  if (
    !['image/png', 'image/jpeg'].includes(mime) ||
    !Number.isSafeInteger(claimedSize) ||
    claimedSize <= 0 ||
    claimedSize > INPUT_LIMIT ||
    bytes.byteLength !== claimedSize
  )
    return false
  const found = dimensions(bytes)
  if (
    !found ||
    !found.width ||
    !found.height ||
    found.width > 4096 ||
    found.height > 4096 ||
    found.width * found.height > PIXEL_LIMIT
  )
    return false
  return mime === 'image/png' ? bytes[0] === 137 : bytes[0] === 255
}

export async function generateImageThumbnails(
  bytes: Uint8Array,
  mime: string
): Promise<Map<64 | 512, Uint8Array>> {
  if (!eligibleImage(bytes, mime, bytes.byteLength))
    throw new Error('Image is not eligible for bounded thumbnails')
  if (
    typeof createImageBitmap !== 'function' ||
    typeof OffscreenCanvas !== 'function'
  )
    throw new Error('This browser cannot generate bounded image thumbnails')
  const original = await createImageBitmap(
    new Blob([Uint8Array.from(bytes)], { type: mime })
  )
  try {
    if (
      !original.width ||
      !original.height ||
      original.width > 4096 ||
      original.height > 4096 ||
      original.width * original.height > PIXEL_LIMIT
    )
      throw new Error('Decoded image dimensions exceed the thumbnail budget')
    const result = new Map<PreviewSize, Uint8Array>()
    /* oxlint-disable no-await-in-loop -- one decode and one encode at a time: two sizes at once double the peak memory for a single preview */
    for (const size of PREVIEW_SIZES) {
      const scale = Math.min(
        1,
        size / Math.max(original.width, original.height)
      )
      const width = Math.max(1, Math.round(original.width * scale))
      const height = Math.max(1, Math.round(original.height * scale))
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Canvas rendering is unavailable')
      context.drawImage(original, 0, 0, width, height)
      const encoded = await canvas.convertToBlob({ type: 'image/png' })
      if (
        encoded.type !== 'image/png' ||
        encoded.size <= 0 ||
        encoded.size > OUTPUT_LIMIT
      )
        throw new Error('Encoded thumbnail exceeds its budget')
      result.set(size, new Uint8Array(await encoded.arrayBuffer()))
    }
    /* oxlint-enable no-await-in-loop */
    return result
  } finally {
    original.close()
  }
}

export async function readBoundedImage(
  stream: ReadableStream<Uint8Array>,
  size: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(size) || size <= 0 || size > INPUT_LIMIT)
    throw new Error('Image exceeds bounded thumbnail input size')
  const reader = stream.getReader()
  const onAbort = () => {
    void reader.cancel(signal?.reason).catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const bytes = new Uint8Array(size)
  let received = 0
  try {
    /* oxlint-disable no-await-in-loop -- the loop consumes an async reader, one chunk at a time, up to the size the review recorded */
    while (true) {
      if (signal?.aborted)
        throw signal.reason ?? new Error('Thumbnail read aborted')
      const chunk = await reader.read()
      if (signal?.aborted)
        throw signal.reason ?? new Error('Thumbnail read aborted')
      if (chunk.done) break
      if (chunk.value.byteLength > size - received)
        throw new Error('Thumbnail source exceeded reviewed size')
      bytes.set(chunk.value, received)
      received += chunk.value.byteLength
    }
    /* oxlint-enable no-await-in-loop */
    if (received !== size) throw new Error('Thumbnail source was truncated')
    return bytes
  } catch (error) {
    await reader.cancel(error).catch(() => {})
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}
