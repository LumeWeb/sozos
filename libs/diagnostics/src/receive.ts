import { isLogLevel, type LogRecord } from '@logtape/logtape'
import { RECORD_KEY, type WireRecord } from './forward'

/** The part of a `Worker` this needs, so a test can stand in for one. */
export interface WorkerMessages {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  removeEventListener(
    type: string,
    listener: (event: MessageEvent) => void
  ): void
}

/**
 * Whether a message is one we sent from inside a worker.
 *
 * A worker shares its `message` channel with Comlink, so the shape is checked
 * rather than trusted: a message that is not a record must cost nothing and throw
 * nothing.
 */
export function wireRecordOf(data: unknown): WireRecord | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const carried = (data as Record<string, unknown>)[RECORD_KEY]
  if (carried === null || typeof carried !== 'object') return undefined
  const record = carried as Partial<WireRecord>
  if (
    !Array.isArray(record.category) ||
    !record.category.every((part) => typeof part === 'string')
  )
    return undefined
  if (typeof record.level !== 'string' || !isLogLevel(record.level))
    return undefined
  if (!Array.isArray(record.message)) return undefined
  if (record.properties === null || typeof record.properties !== 'object')
    return undefined
  if (typeof record.timestamp !== 'number') return undefined
  return {
    category: record.category,
    level: record.level,
    message: record.message,
    properties: record.properties as Record<string, unknown>,
    timestamp: record.timestamp
  }
}

/**
 * A received record, as the sinks on this side expect one.
 *
 * The worker already scrubbed it and already decided it was worth sending; this
 * only restores the fields a formatter reads, so both threads produce a file that
 * reads as one timeline.
 */
export function recordFromWire(wire: WireRecord): LogRecord {
  return {
    category: wire.category,
    level: wire.level,
    message: wire.message,
    rawMessage: wire.message
      .filter((part): part is string => typeof part === 'string')
      .join(''),
    properties: wire.properties,
    timestamp: wire.timestamp
  }
}

/**
 * Feeds a worker's records to `receive` for as long as it listens.
 *
 * Returns the way to stop, because a transport that is retired must not leave a
 * listener holding the diagnostics buffer alive.
 */
export function attachWorkerLogging(
  worker: WorkerMessages,
  receive: (record: WireRecord) => void
): () => void {
  const listener = (event: MessageEvent) => {
    const wire = wireRecordOf(event.data)
    if (wire) receive(wire)
  }
  worker.addEventListener('message', listener)
  return () => worker.removeEventListener('message', listener)
}
