import { getJsonLinesFormatter, type LogRecord } from '@logtape/logtape'
import type { Diagnostics } from './configure'

/** What a build can say about itself when a report is written. */
export interface ReportContext {
  readonly app?: Record<string, unknown>
  readonly spec?: string
}

/**
 * A JSON Lines file, one record per line.
 *
 * LogTape formats the records, because its formatter already knows how to render
 * an interpolated message, a bigint and an error, and a second opinion here would
 * be a second format. The header is ours: a record without a build cannot be
 * acted on.
 */
export function diagnosticsText(
  records: readonly LogRecord[],
  context: ReportContext = {},
  environment: Record<string, unknown> = environmentOf()
): string {
  const format = getJsonLinesFormatter()
  const header = JSON.stringify({
    kind: 'sozos-diagnostics',
    at: new Date().toISOString(),
    app: context.app ?? null,
    spec: context.spec ?? null,
    environment
  })
  const lines = records.map((record) => format(record))
  return [header, ...lines].join('\n')
}

/** What the tab can say about itself, and what a reader will ask for first. */
export function environmentOf(): Record<string, unknown> {
  const nav = (globalThis as { navigator?: Navigator }).navigator
  return {
    userAgent: nav?.userAgent ?? null,
    language: nav?.language ?? null,
    origin: (globalThis as { location?: Location }).location?.origin ?? null,
    timezone:
      (
        globalThis as { Intl?: typeof Intl }
      ).Intl?.DateTimeFormat?.().resolvedOptions().timeZone ?? null,
    href: (globalThis as { location?: Location }).location?.href ?? null
  }
}

/**
 * Hands the report to the browser as a file.
 *
 * There is no endpoint to send it to and no consent to ask for one; the person who
 * is looking at a broken screen is the one who decides what to send.
 */
export function downloadDiagnostics(
  diagnostics: Diagnostics,
  context: ReportContext = {},
  filename = 'sozos-diagnostics.jsonl'
): void {
  const text = diagnosticsText(diagnostics.records(), {
    ...context,
    spec: context.spec ?? diagnostics.spec
  })
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/x-ndjson' })
  )
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.click()
  URL.revokeObjectURL(url)
}
