import type { LogRecord, Sink } from '@logtape/logtape'

/**
 * A sink that holds the most recent records in memory.
 *
 * This is the one thing LogTape has no primitive for: `fingersCrossed` buffers
 * and then either flushes or discards, and what a download needs is the window
 * that was there anyway. It stays ten lines because that is all it is.
 */
export interface MemorySink extends Sink {
  readonly records: () => readonly LogRecord[]
  readonly clear: () => void
}

/** How many records a download carries by default: enough for a report, bounded. */
export const DEFAULT_SIZE = 500

export function createMemorySink(size: number = DEFAULT_SIZE): MemorySink {
  if (!Number.isSafeInteger(size) || size < 1)
    throw new RangeError(`A record window of ${String(size)} is not a size`)

  const held: LogRecord[] = []
  let next = 0

  const sink = ((record: LogRecord) => {
    if (held.length < size) held.push(record)
    else {
      held[next] = record
      next = (next + 1) % size
    }
  }) as MemorySink & { records: () => readonly LogRecord[]; clear: () => void }

  // Oldest first, so a file reads as a timeline without the caller sorting it.
  sink.records = () =>
    held.length < size ? held : [...held.slice(next), ...held.slice(0, next)]
  sink.clear = () => {
    held.length = 0
    next = 0
  }
  return sink
}
