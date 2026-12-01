import { isLogLevel, parseLogLevel, type LogLevel } from '@logtape/logtape'

/**
 * One entry of a level spec: the category it names, and the level it asks for.
 *
 * `null` silences the category. That is how a person narrows a spec that is
 * otherwise too loud without having to rewrite the rest of it.
 */
export interface SpecEntry {
  readonly category: readonly string[]
  readonly level: LogLevel | null
}

/**
 * A parsed spec, and the entries that were dropped.
 *
 * Dropped entries are kept and reported rather than thrown away silently: a typo
 * in a query string is somebody trying to see more, and failing the whole spec
 * would take away the part they got right.
 */
export interface Spec {
  readonly entries: readonly SpecEntry[]
  readonly rejected: readonly string[]
}

/** Where a spec that names nothing starts: the app's own tree. */
export const ROOT: readonly string[] = ['sozos']

const SILENT = new Set(['off', 'none', 'silent', 'false', '0'])

/**
 * The names a person reaches for before reading a list.
 *
 * LogTape spells the fourth level `warning`; every console in the world spells it
 * `warn`, and someone typing a query string is not going to know the difference.
 */
const ALIASES: Readonly<Record<string, string>> = {
  warn: 'warning',
  err: 'error',
  crit: 'fatal',
  critical: 'fatal'
}

function readLevel(text: string): LogLevel | null | undefined {
  const name = text.trim().toLowerCase()
  if (SILENT.has(name)) return null
  const spelled = ALIASES[name] ?? name
  if (!isLogLevel(spelled)) return undefined
  return parseLogLevel(spelled)
}

/**
 * Parses `category=level, category=level`.
 *
 * A bare `level` with no category applies to the app's root, so the shortest
 * thing that works (`?log=debug`) is also the most common thing someone wants.
 * `*` means the whole tree, including LogTape's own meta logger.
 */
export function parseSpec(text: string): Spec {
  const entries: SpecEntry[] = []
  const rejected: string[] = []
  for (const raw of text.split(',')) {
    const entry = raw.trim()
    if (entry === '') continue
    const split = entry.indexOf('=')
    if (split === -1) {
      const level = readLevel(entry)
      if (level === undefined) rejected.push(entry)
      else entries.push({ category: ROOT, level })
      continue
    }
    const name = entry.slice(0, split).trim()
    const level = readLevel(entry.slice(split + 1))
    // `sozos.=debug` splits into a category holding `''`. LogTape either refuses
    // it — and the app has already written the spec down, so the tab will not boot
    // again — or it matches nothing and the request disappears. Neither is a
    // filter, so the entry is dropped like an unknown level.
    const segments =
      name === '*' ? [] : name.split('.').map((part) => part.trim())
    if (
      level === undefined ||
      name === '' ||
      segments.some((part) => part === '')
    ) {
      rejected.push(entry)
      continue
    }
    entries.push({ category: segments, level })
  }
  return { entries, rejected }
}

/**
 * Whether a spec asks for silence and nothing else.
 *
 * A spec that only silences is worth honouring for the visit it was typed on and
 * worth forgetting afterwards: a browser that remembered `off` would be a browser
 * that never logs again, which is the opposite of why somebody types it.
 */
export function isSilentSpec(text: string): boolean {
  const { entries } = parseSpec(text)
  return entries.length > 0 && entries.every((entry) => entry.level === null)
}
