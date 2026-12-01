import type { LogRecord, Sink } from '@logtape/logtape'

/**
 * The signed fields a storage provider hands back.
 *
 * A refusal message quotes the URL it refused, and that URL carries the app's
 * signatures. LogTape's formatters escape control characters; they have no reason
 * to know what a signature looks like, so this file does.
 */
const SIGNED =
  /([?&;](?:sv|sc|ss|code|state|access_token|refresh_token|id_token)=)[^&;\s"']*/gi

/** A bearer token, wherever a header was copied into a message. */
const BEARER = /(Bearer\s+)[\w.~+/=-]{8,}/gi

/** A property whose name says what it is, whatever its value says. */
const SECRET =
  /phrase|app.?_?key|token|authorization|secret|password|cookie|credential|signature/i

/** Long enough for a provider's sentence, short enough to read in a report. */
const MAX_TEXT = 300

/** Deep enough for the objects this app logs, shallow enough to stay bounded. */
const MAX_DEPTH = 4

const MAX_ITEMS = 50

export function cleanText(text: string): string {
  const scrubbed = text
    .replace(SIGNED, '$1[redacted]')
    .replace(BEARER, '$1[redacted]')
  return scrubbed.length > MAX_TEXT
    ? `${scrubbed.slice(0, MAX_TEXT)}…`
    : scrubbed
}

function cleanValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (typeof value === 'string') return cleanText(value)
  if (value === null || value === undefined) return value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return `${value.toString()}n`
  // A function here is a LogTape `Lazy`, or a handle that would not survive a
  // clone. Reading it to log it would be the logging causing work.
  if (typeof value === 'function' || typeof value === 'symbol') return '[value]'
  if (value instanceof Error)
    return { name: value.name, message: cleanText(value.message) }
  if (depth >= MAX_DEPTH) return '[depth]'
  if (seen.has(value)) return '[cycle]'
  seen.add(value)
  if (Array.isArray(value))
    return value
      .slice(0, MAX_ITEMS)
      .map((item) => cleanValue(item, depth + 1, seen))
  const cleaned: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(cleaned).length >= MAX_ITEMS) break
    cleaned[key] = SECRET.test(key)
      ? '[redacted]'
      : cleanValue(inner, depth + 1, seen)
  }
  return cleaned
}

/**
 * The same record with its values scrubbed.
 *
 * Everything a formatter will print is a value inside `message` or inside
 * `properties`; the message template itself is ours and needs no scrubbing.
 */
export function redactRecord(record: LogRecord): LogRecord {
  return {
    ...record,
    message: record.message.map((part) => cleanValue(part, 0)),
    properties: cleanValue(record.properties, 0) as Record<string, unknown>
  }
}

/**
 * A sink that scrubs before it writes.
 *
 * Call sites are many and sinks are one, so every sink is wrapped once where the
 * configuration is assembled and no call site has to remember this.
 */
export function redacting(sink: Sink): Sink {
  return (record: LogRecord) => sink(redactRecord(record))
}
