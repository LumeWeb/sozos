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

/**
 * Shortest value worth calling a secret.
 *
 * A three-letter phrase would shred every message it appears inside, and a value
 * too short to be an app key or a recovery phrase is not one.
 */
const MIN_SECRET = 8

/** How many remembered values are worth checking on every string. */
const MAX_SECRETS = 8

export function cleanText(
  text: string,
  secrets: readonly string[] = []
): string {
  const scrubbed = redactLiterals(text, secrets)
    .replace(SIGNED, '$1[redacted]')
    .replace(BEARER, '$1[redacted]')
  return scrubbed.length > MAX_TEXT
    ? `${scrubbed.slice(0, MAX_TEXT)}…`
    : scrubbed
}

/**
 * Replaces the values the app said were secrets.
 *
 * Split rather than a built pattern: a phrase may hold any character, and quoting
 * it into a regex is how a redaction quietly stops matching.
 */
function redactLiterals(text: string, secrets: readonly string[]): string {
  let scrubbed = text
  for (const secret of secrets) {
    if (secret.length < MIN_SECRET || secret.length > MAX_TEXT) continue
    if (scrubbed.includes(secret))
      scrubbed = scrubbed.split(secret).join('[redacted]')
  }
  return scrubbed
}

function cleanPrimitive(
  value: unknown,
  secrets: readonly string[]
):
  | { readonly known: true; readonly value: unknown }
  | { readonly known: false } {
  if (typeof value === 'string')
    return { known: true, value: cleanText(value, secrets) }
  if (value === null || value === undefined) return { known: true, value }
  if (typeof value === 'number' || typeof value === 'boolean')
    return { known: true, value }
  if (typeof value === 'bigint')
    return { known: true, value: `${value.toString()}n` }
  // A function here is a LogTape `Lazy`, or a handle that would not survive a
  // clone. Reading it to log it would be the logging causing work.
  if (typeof value === 'function' || typeof value === 'symbol')
    return { known: true, value: '[value]' }
  return { known: false }
}

/** A collection that `Object.entries` would reduce to `{}`. */
function cleanKnownObject(
  value: object,
  depth: number,
  seen: WeakSet<object>,
  secrets: readonly string[]
):
  | { readonly known: true; readonly value: unknown }
  | { readonly known: false } {
  if (value instanceof Date)
    return {
      known: true,
      value: Number.isNaN(value.getTime())
        ? '[invalid date]'
        : value.toISOString()
    }
  // An app key is a byte array, and a byte array logged as an object of numbers
  // is the key with its name filed off.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
    return { known: true, value: `[bytes ${value.byteLength}]` }
  if (value instanceof Error)
    return {
      known: true,
      value: { name: value.name, message: cleanText(value.message, secrets) }
    }
  if (value instanceof Map) {
    const cleaned: Record<string, unknown> = {}
    for (const [key, inner] of value) {
      if (Object.keys(cleaned).length >= MAX_ITEMS) break
      const name = typeof key === 'string' ? key : String(key)
      cleaned[name] = SECRET.test(name)
        ? '[redacted]'
        : cleanValue(inner, depth + 1, seen, secrets)
    }
    return { known: true, value: cleaned }
  }
  if (value instanceof Set) {
    const cleaned: unknown[] = []
    for (const inner of value) {
      if (cleaned.length >= MAX_ITEMS) break
      cleaned.push(cleanValue(inner, depth + 1, seen, secrets))
    }
    return { known: true, value: cleaned }
  }
  return { known: false }
}

function cleanValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  secrets: readonly string[]
): unknown {
  const primitive = cleanPrimitive(value, secrets)
  if (primitive.known) return primitive.value
  if (value === null || typeof value !== 'object') return '[value]'
  const object = value as object
  if (seen.has(object)) return '[cycle]'
  if (depth >= MAX_DEPTH) return '[depth]'
  seen.add(object)
  const known = cleanKnownObject(object, depth, seen, secrets)
  if (known.known) return known.value
  if (Array.isArray(object))
    return object
      .slice(0, MAX_ITEMS)
      .map((item) => cleanValue(item, depth + 1, seen, secrets))
  const cleaned: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(
    object as Record<string, unknown>
  )) {
    if (Object.keys(cleaned).length >= MAX_ITEMS) break
    cleaned[key] = SECRET.test(key)
      ? '[redacted]'
      : cleanValue(inner, depth + 1, seen, secrets)
  }
  return cleaned
}

/**
 * The same record with its values scrubbed.
 *
 * Everything a formatter will print is a value inside `message` or inside
 * `properties`; the message template itself is ours and needs no scrubbing.
 */
export function redactRecord(
  record: LogRecord,
  secrets: readonly string[] = []
): LogRecord {
  const seen = new WeakSet<object>()
  return {
    ...record,
    message: record.message.map((part) => cleanValue(part, 0, seen, secrets)),
    properties: cleanValue(record.properties, 0, seen, secrets) as Record<
      string,
      unknown
    >
  }
}

/**
 * A sink that scrubs before it writes.
 *
 * Call sites are many and sinks are one, so every sink is wrapped once where the
 * configuration is assembled and no call site has to remember this. The secrets
 * are read per record because the app learns a phrase long after the logger was
 * configured.
 */
export function redacting(
  sink: Sink,
  secrets: () => readonly string[] = () => []
): Sink {
  return (record: LogRecord) => sink(redactRecord(record, secrets()))
}

/**
 * A value the app knows is secret, in any of the shapes a key arrives in.
 *
 * An app key is bytes on the wire, and a report prints whichever spelling the
 * formatter happened to choose: hex from one seam, base64 from another, the raw
 * characters from a third. All of them are worth scrubbing.
 */
export type SecretValue = string | ArrayBuffer | ArrayBufferView

/** Every spelling of a byte string that a formatter might print. */
function spellingsOf(value: ArrayBuffer | ArrayBufferView): string[] {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')
  return [
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    btoa(binary),
    binary
  ]
}

/**
 * The values the app has told the logger are secrets.
 *
 * Bounded on both ends: a value too short to be one is refused, and the list keeps
 * only the most recent, because every string is checked against all of them. An
 * object that is not bytes is ignored rather than guessed at: a handle's readable
 * identity is the caller's to name.
 */
export function createSecretList(): {
  readonly add: (value: SecretValue | unknown) => void
  readonly values: () => readonly string[]
} {
  const held: string[] = []
  const add = (value: string) => {
    if (value.length < MIN_SECRET || value.length > MAX_TEXT) return
    const at = held.indexOf(value)
    if (at !== -1) held.splice(at, 1)
    held.push(value)
    if (held.length > MAX_SECRETS) held.shift()
  }
  return {
    add(value) {
      if (typeof value === 'string') add(value)
      else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
        for (const spelling of spellingsOf(value)) add(spelling)
    },
    values: () => held
  }
}
