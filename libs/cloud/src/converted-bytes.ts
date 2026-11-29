import { readToEnd, slice } from '@openpgp/web-stream-tools'
import type {
  FileConversion,
  FileResource,
  ResourceEntry
} from '@sozos/contracts'

/**
 * Converter support shared by the drive adapters: the question a source answers
 * about a converted file, a stream over bytes already measured, and a cache that
 * lets review and the write share one download.
 *
 * `@openpgp/web-stream-tools` does the stream work: `readToEnd` measures, and
 * `slice` serves, returning a `subarray` of bytes already in hand.
 */

export function isConverted(
  entry: ResourceEntry | null
): entry is FileResource & { converted: FileConversion } {
  return !!entry && 'converted' in entry && entry.converted !== undefined
}

/** A byte range as the transfer asks for it: inclusive at both ends. */
export interface ByteRange {
  start: number
  end: number
}

/**
 * Serves bytes already in hand, honouring a byte range when one was requested.
 *
 * `slice` clamps a range that runs past the end, so a reader asking for the tail of
 * a file gets what exists.
 */
export function bytesStream(
  bytes: Uint8Array,
  range?: ByteRange
): ReadableStream<Uint8Array> {
  const sliced = range
    ? slice(bytes, range.start, range.end + 1)
    : slice(bytes, 0, Infinity)
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (sliced.byteLength) controller.enqueue(sliced)
      controller.close()
    }
  })
}

/** Reads a stream to its end; a partial measured length is an error. */
export async function drainStream(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
  // The generic says the bytes are bytes: the default return of `readToEnd` is
  // `Uint8Array | string`, because the library also reads streams of text.
  return readToEnd<Uint8Array>(stream)
}

/**
 * Converted bytes one session keeps, up to a byte budget.
 *
 * A measured length is always kept. The bytes behind it stay while the budget
 * allows, oldest evicted first, because repeating a measurement means another
 * download.
 */
export class ConvertedBytes {
  readonly #limit: number
  readonly #sizes = new Map<string, number>()
  readonly #bytes = new Map<string, Uint8Array>()
  #held = 0

  constructor(limit = 64 * 1024 * 1024) {
    this.#limit = limit
  }

  /** The exact length this session measured, if it measured one. */
  size(id: string): number | undefined {
    return this.#sizes.get(id)
  }

  /** The bytes this session still holds, if they are within the budget. */
  bytes(id: string): Uint8Array | undefined {
    return this.#bytes.get(id)
  }

  /**
   * Measures an export as it arrives, keeping its bytes only while they fit.
   *
   * The whole body never has to be in memory: past the budget the chunks are counted
   * and dropped, and the length is all this session keeps.
   */
  async measure(
    id: string,
    stream: ReadableStream<Uint8Array>
  ): Promise<number> {
    const reader = stream.getReader()
    const held: Uint8Array[] = []
    let length = 0
    let buffered = 0
    let complete = true
    for (;;) {
      // One chunk at a time: a stream's next chunk is not available until this one
      // has been read.
      // oxlint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (complete && buffered + value.byteLength <= this.#limit) {
        held.push(value)
        buffered += value.byteLength
      } else complete = false
    }
    if (complete) {
      const bytes = new Uint8Array(length)
      let offset = 0
      for (const chunk of held) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return this.remember(id, bytes)
    }
    // Too large to keep: the length is recorded and the bytes behind it are not.
    this.#sizes.set(id, length)
    const previous = this.#bytes.get(id)
    if (previous) {
      this.#bytes.delete(id)
      this.#held -= previous.byteLength
    }
    return length
  }

  /** Stores the length, and the bytes while they fit. Returns the length. */
  remember(id: string, bytes: Uint8Array): number {
    this.#sizes.set(id, bytes.byteLength)
    // A re-measure replaces the entry: keeping the old bytes in the total would
    // count one document twice and evict the copy just stored.
    const previous = this.#bytes.get(id)
    if (previous) {
      this.#bytes.delete(id)
      this.#held -= previous.byteLength
    }
    if (bytes.byteLength > this.#limit) return bytes.byteLength
    this.#bytes.set(id, bytes)
    this.#held += bytes.byteLength
    for (const key of this.#bytes.keys()) {
      if (this.#held <= this.#limit) break
      const kept = this.#bytes.get(key)!
      this.#bytes.delete(key)
      this.#held -= kept.byteLength
    }
    return bytes.byteLength
  }
}
