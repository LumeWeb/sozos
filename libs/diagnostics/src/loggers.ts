import type { LoggerConfig, LogLevel } from '@logtape/logtape'
import { parseSpec } from './spec'

/** What the app has when nobody has said otherwise: quiet, but not silent. */
export const DEFAULT_LEVEL: LogLevel = 'warning'

/**
 * The logger configs a spec implies, all attached to the same sinks.
 *
 * Every entry names the sinks itself and overrides what it would inherit, so a
 * record reaches one line: the level that decides for a category is the nearest one
 * the spec wrote, rather than whichever ancestor happens to be quieter.
 */
export function loggersFor(
  spec: string,
  sinks: readonly string[]
): LoggerConfig<string, string>[] {
  const { entries } = parseSpec(spec)
  const asksForEverything = entries.some((entry) => entry.category.length === 0)
  const loggers: LoggerConfig<string, string>[] = entries.map((entry) => ({
    category: [...entry.category],
    lowestLevel: entry.level,
    sinks: [...sinks],
    parentSinks: 'override'
  }))
  if (!asksForEverything)
    loggers.unshift({
      category: [],
      lowestLevel: DEFAULT_LEVEL,
      sinks: [...sinks],
      parentSinks: 'override'
    })
  // LogTape reports its own troubles — a sink that threw, a filter that did — on
  // `logtape.meta`. Those are only the app's business once they are errors, and a
  // spec that asked for the whole tree has asked for these too.
  if (!asksForEverything)
    loggers.push({
      category: ['logtape'],
      lowestLevel: 'error',
      sinks: [...sinks],
      parentSinks: 'override'
    })
  return loggers
}
