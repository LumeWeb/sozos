import type { LogRecord, Sink } from '@logtape/logtape'
import {
  CREDIT_CARD_NUMBER_PATTERN,
  EMAIL_ADDRESS_PATTERN,
  JWT_PATTERN,
  KR_RRN_PATTERN,
  US_SSN_PATTERN
} from '@logtape/redaction'

/**
 * The signed fields a storage provider hands back.
 *
 * A refusal message quotes the URL it refused, and that URL carries the app's
 * signatures. LogTape's formatters escape control characters; they have no reason
 * to know what a signature looks like, so this file does.
 */
/**
 * A separator as it arrives: a URL, an HTML attribute, a percent-encoded pair, or
 * a JSON body that escaped the ampersand on the way through.
 */
const SEPARATOR = String.raw`[?&;]|&amp;|%3F|%26|\\u0026`

/** The parameter names that carry a signature or a credential. */
const PARAM =
  'sv|sc|ss|code|state|token|access_token|refresh_token|id_token|sig|signature|key|api_?key|client_secret|password|session'

/**
 * A signed field and the value after it.
 *
 * The value runs to the next plain separator and no further, so an encoded URL
 * loses the rest of its query along with the signature. Losing `&page=2` from a
 * report costs nothing; printing a signature costs the app its access.
 */
const SIGNED = new RegExp(
  String.raw`((?:${SEPARATOR})\s*(?:${PARAM})(?:=|%3D))[^&;\s"'<>]*`,
  'gi'
)

/** A bearer token, wherever a header was copied into a message. */
const BEARER = /(Bearer\s+)[\w.~+/=-]{8,}/gi

/**
 * A header dump, which is the one place a credential is spelled with no parameter
 * name in front of it. HTTP logging is how this reaches a report.
 */
const HEADER =
  /((?:^|[\s,{"])"?(?:x-[\w-]+|authorization|proxy-authorization|cookie|set-cookie|api-key)"?\s*:\s*)("[^"]*"|[^\r\n,}]+)/gi

/**
 * The account words, when nothing in front of them names them.
 *
 * A recovery phrase is twelve or more short lowercase words in a row. Ordinary
 * English breaks the run on `a`, `to`, `of` and `is`, which is what keeps this from
 * redacting a sentence; losing one line of a report to a false positive costs
 * nothing, and printing a phrase costs the account.
 */
const PHRASE = /\b(?:[a-z]{3,8}\s+){11,}[a-z]{3,8}\b/g

/**
 * What a report says instead of a value it will not print.
 *
 * Named here and nowhere else, so the file spells each marker once: a reader who
 * greps for `[redacted]` finds the definition and the tests, not fifteen copies.
 */
export const MARK = {
  /** A value that was a secret, or was named like one. */
  redacted: '[redacted]',
  /** A value whose type has no printable form here: a function, a symbol. */
  value: '[value]',
  /** A reference that points back at something already being cleaned. */
  cycle: '[cycle]',
  /** A value deeper than a report is willing to walk. */
  depth: '[depth]',
  /** A `Date` whose time is `NaN`. */
  invalidDate: '[invalid date]',
  /** Bytes, which are reported by their length and never by their contents. */
  bytes: (length: number) => `[bytes ${length}]`
} as const

/** A property whose name says what it is, whatever its value says. */
const SECRET =
  /phrase|mnemonic|seed|words|app.?_?key|token|authorization|secret|password|cookie|credential|signature/i

/** Long enough for a provider's sentence, short enough to read in a report. */
const MAX_TEXT = 300

/**
 * How much of a string the window keeps.
 *
 * Longer than what a report prints, because a secret learned after the record was
 * logged has to still be in the window when it is learned: clipping to the printed
 * length on the way in would leave the first characters of a phrase in the report
 * and nothing for `suspect` to replace.
 */
export const MAX_STORED_TEXT = 2_000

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

/**
 * The shapes a value arrives in as personal data rather than as a credential.
 *
 * A file the app imports is named by whoever made it, and a refusal quotes the name
 * it refused. `@logtape/redaction` curates what those look like, and the credit card
 * one is handled apart below: it is the only pattern whose replacement decides
 * whether a match is worth redacting.
 */
const SHIPPED = [
  { name: 'email', pattern: EMAIL_ADDRESS_PATTERN },
  { name: 'jwt', pattern: JWT_PATTERN },
  { name: 'ssn', pattern: US_SSN_PATTERN },
  { name: 'rrn', pattern: KR_RRN_PATTERN }
] as const

/**
 * Whether the card pattern would redact this match.
 *
 * The pattern matches any 13-19 digit run, and its replacement decides: it hands the
 * match back untouched when no card in it passes the Luhn check. It is asked through
 * `String.replace` so it sees the same arguments the library gives it — the match,
 * then the capture groups, the offset and the whole string.
 */
function redactsCard(match: string): boolean {
  const { pattern, replacement } = CREDIT_CARD_NUMBER_PATTERN
  if (typeof replacement !== 'function') return true
  return match.replace(pattern, replacement) !== match
}

/** One thing a string can say that has to be replaced before it is printed. */
export interface TextRule {
  /** The name a test and a comment can point at. */
  readonly name: string
  readonly scrub: (text: string) => string
}

/**
 * Every text rule, in the order they apply.
 *
 * A rule is a named function rather than a line in a chain, so a test can point at
 * the one that stopped working and a new rule is one entry here. The tests give
 * every rule a sample, and fail a rule that arrives without one.
 *
 * The rules are independent: each one's output is already redacted to the next, so
 * applying the list twice is the same as applying it once — which matters, because
 * a record is scrubbed again when a report is written. A rule that overlaps an
 * earlier one has to keep that true, and say so here.
 *
 * The literal values the app has named are not in the list: they arrive with each
 * call rather than with the configuration, and they run first.
 */
export const TEXT_RULES: readonly TextRule[] = [
  {
    name: 'signed',
    scrub: (text) => text.replace(SIGNED, `$1${MARK.redacted}`)
  },
  {
    name: 'header',
    scrub: (text) => text.replace(HEADER, `$1${MARK.redacted}`)
  },
  {
    name: 'bearer',
    scrub: (text) => text.replace(BEARER, `$1${MARK.redacted}`)
  },
  { name: 'phrase', scrub: (text) => text.replace(PHRASE, MARK.redacted) },
  ...SHIPPED.map(({ name, pattern }) => ({
    name,
    scrub: (text: string) => text.replace(pattern.pattern, MARK.redacted)
  })),
  {
    name: 'card',
    scrub: (text: string) =>
      text.replace(CREDIT_CARD_NUMBER_PATTERN.pattern, (match: string) =>
        redactsCard(match) ? MARK.redacted : match
      )
  }
]

/**
 * The text with every rule applied and nothing cut.
 *
 * For the one field where the length is the point: a report's address is how
 * somebody finds the screen again, and the route and `?log=` are usually at the end
 * of it.
 */
export function scrubText(
  text: string,
  secrets: readonly string[] = []
): string {
  return TEXT_RULES.reduce(
    (held, rule) => rule.scrub(held),
    redactLiterals(text, secrets)
  )
}

/**
 * The text scrubbed, then cut to `limit` for whatever is about to print it.
 *
 * The rules read a window of `limit + MAX_TEXT` and never the whole value: a shard
 * buffer can reach 64 MB, and the email pattern's local part runs to the end of the
 * string looking for its `@`, so an unbounded scan of one costs more than the line
 * is worth. The `MAX_TEXT` on top of the print length is the room a secret needs:
 * `redactLiterals` skips a value longer than `MAX_TEXT`, so one that starts before
 * the cut ends inside the window and is still replaced.
 */
export function cleanText(
  text: string,
  secrets: readonly string[] = [],
  limit: number = MAX_TEXT
): string {
  const window = limit + MAX_TEXT
  const scrubbed = scrubText(
    text.length > window ? text.slice(0, window) : text,
    secrets
  )
  return scrubbed.length > limit ? `${scrubbed.slice(0, limit)}…` : scrubbed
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
      scrubbed = scrubbed.split(secret).join(MARK.redacted)
  }
  return scrubbed
}

function cleanPrimitive(
  value: unknown,
  secrets: readonly string[],
  limit: number
):
  | { readonly known: true; readonly value: unknown }
  | { readonly known: false } {
  if (typeof value === 'string')
    return { known: true, value: cleanText(value, secrets, limit) }
  if (value === null || value === undefined) return { known: true, value }
  if (typeof value === 'number' || typeof value === 'boolean')
    return { known: true, value }
  if (typeof value === 'bigint')
    return { known: true, value: `${value.toString()}n` }
  // A function here is a LogTape `Lazy`, or a handle that would not survive a
  // clone. Reading it to log it would be the logging causing work.
  if (typeof value === 'function' || typeof value === 'symbol')
    return { known: true, value: MARK.value }
  return { known: false }
}

/** A collection that `Object.entries` would reduce to `{}`. */
function cleanKnownObject(
  value: object,
  depth: number,
  seen: WeakMap<object, unknown>,
  secrets: readonly string[],
  limit: number
):
  | { readonly known: true; readonly value: unknown }
  | { readonly known: false } {
  if (value instanceof Date)
    return {
      known: true,
      value: Number.isNaN(value.getTime())
        ? MARK.invalidDate
        : value.toISOString()
    }
  // An app key is a byte array, and a byte array logged as an object of numbers
  // is the key with its name filed off.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
    return { known: true, value: MARK.bytes(value.byteLength) }
  if (value instanceof Error)
    return {
      known: true,
      value: {
        name: value.name,
        message: cleanText(value.message, secrets, limit)
      }
    }
  if (value instanceof Map) {
    const cleaned: Record<string, unknown> = {}
    for (const [key, inner] of value) {
      if (Object.keys(cleaned).length >= MAX_ITEMS) break
      const name = typeof key === 'string' ? key : String(key)
      cleaned[name] = SECRET.test(name)
        ? MARK.redacted
        : cleanValue(inner, depth + 1, seen, secrets, limit)
    }
    return { known: true, value: cleaned }
  }
  if (value instanceof Set) {
    const cleaned: unknown[] = []
    for (const inner of value) {
      if (cleaned.length >= MAX_ITEMS) break
      cleaned.push(cleanValue(inner, depth + 1, seen, secrets, limit))
    }
    return { known: true, value: cleaned }
  }
  return { known: false }
}

function cleanValue(
  value: unknown,
  depth: number,
  seen: WeakMap<object, unknown>,
  secrets: readonly string[],
  limit: number
): unknown {
  const primitive = cleanPrimitive(value, secrets, limit)
  if (primitive.known) return primitive.value
  if (value === null || typeof value !== 'object') return MARK.value
  const object = value as object
  // A value that appears twice — LogTape puts an interpolated name in the message
  // and in the properties — is cleaned once and reused. What a child that points
  // back here reads is the placeholder, which is the only `[cycle]` in the record.
  if (seen.has(object)) return seen.get(object)
  if (depth >= MAX_DEPTH) return MARK.depth
  seen.set(object, MARK.cycle)
  const known = cleanKnownObject(object, depth, seen, secrets, limit)
  if (known.known) {
    seen.set(object, known.value)
    return known.value
  }
  if (Array.isArray(object)) {
    const cleaned = object
      .slice(0, MAX_ITEMS)
      .map((item) => cleanValue(item, depth + 1, seen, secrets, limit))
    seen.set(object, cleaned)
    return cleaned
  }
  const cleaned: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(
    object as Record<string, unknown>
  )) {
    if (Object.keys(cleaned).length >= MAX_ITEMS) break
    cleaned[key] = SECRET.test(key)
      ? MARK.redacted
      : cleanValue(inner, depth + 1, seen, secrets, limit)
  }
  seen.set(object, cleaned)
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
  secrets: readonly string[] = [],
  limit: number = MAX_TEXT
): LogRecord {
  const seen = new WeakMap<object, unknown>()
  return {
    ...record,
    message: record.message.map((part) =>
      cleanValue(part, 0, seen, secrets, limit)
    ),
    properties: cleanValue(
      record.properties,
      0,
      seen,
      secrets,
      limit
    ) as Record<string, unknown>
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
  secrets: () => readonly string[] = () => [],
  limit: number = MAX_TEXT
): Sink {
  return (record: LogRecord) => sink(redactRecord(record, secrets(), limit))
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
  // One entry per value, holding every spelling it can print as. Counting spellings
  // instead would make a byte key cost three places in a list of eight, so a third
  // key would evict the first and the first would print in full.
  const held: (readonly string[])[] = []
  const worth = (spelling: string) =>
    spelling.length >= MIN_SECRET && spelling.length <= MAX_TEXT
  /** What a value can be printed as, or nothing when it is not a secret we spell. */
  const spellingsFor = (value: SecretValue | unknown): string[] => {
    if (typeof value === 'string') return [value]
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
      return spellingsOf(value)
    return []
  }
  return {
    add(value) {
      const kept = [...new Set(spellingsFor(value))].filter(worth)
      if (kept.length === 0) return
      // A value named twice arrives under a different spelling each time — bytes
      // from one seam, the hex the next seam read out of them — so a group is
      // found by any spelling it shares, and the two sets are merged rather than
      // one standing in for the other.
      const at = held.findIndex((group) =>
        group.some((spelling) => kept.includes(spelling))
      )
      if (at === -1) {
        held.push(kept)
        if (held.length > MAX_SECRETS) held.shift()
        return
      }
      const found = held[at] ?? []
      const merged = [...new Set([...found, ...kept])]
      held.splice(at, 1)
      held.push(merged)
    },
    values: () => held.flat()
  }
}
