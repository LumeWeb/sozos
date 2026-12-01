import { getJsonLinesFormatter, type LogRecord } from '@logtape/logtape'
import type { Diagnostics } from './configure'
import { scrubText } from './redact'

/** How long a downloaded report's URL stays alive after the click. */
const REVOKE_AFTER_MS = 60_000

/** The three names a report carries: its kind in the header, its type, its file. */
export const REPORT_KIND = 'sozos-diagnostics'
export const REPORT_MIME = 'application/x-ndjson'
export const REPORT_FILE = `${REPORT_KIND}.jsonl`

/** What a tab can say about itself, and what a reader asks for first. */
export interface Environment {
  readonly userAgent: string | null
  readonly language: string | null
  readonly origin: string | null
  readonly timezone: string | null
  /** Scrubbed of credential parameters, and deliberately not length-cut. */
  readonly href: string | null
}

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
  environment: Partial<Environment> = environmentOf()
): string {
  const format = getJsonLinesFormatter()
  const header = JSON.stringify({
    kind: REPORT_KIND,
    at: new Date().toISOString(),
    app: context.app ?? null,
    spec: context.spec ?? null,
    environment
  })
  const lines = records.map((record) => format(record))
  return [header, ...lines].join('\n')
}

export function environmentOf(): Environment {
  const nav = (globalThis as { navigator?: Navigator }).navigator
  return {
    userAgent: nav?.userAgent ?? null,
    language: nav?.language ?? null,
    origin: (globalThis as { location?: Location }).location?.origin ?? null,
    timezone:
      (
        globalThis as { Intl?: typeof Intl }
      ).Intl?.DateTimeFormat?.().resolvedOptions().timeZone ?? null,
    // The sign-in screen is where somebody is most likely to be asked for a
    // report, and that address holds the callback's `code` and `state`: the header
    // is the one part of the file no sink scrubs. Scrubbed without the length cut a
    // message gets, because the route and the `?log=` that reproduce a problem are
    // at the end of a long address.
    href:
      scrubText((globalThis as { location?: Location }).location?.href ?? '') ||
      null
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
  filename = REPORT_FILE
): void {
  const text = diagnosticsText(diagnostics.records(), {
    ...context,
    spec: context.spec ?? diagnostics.spec
  })
  const url = URL.createObjectURL(new Blob([text], { type: REPORT_MIME }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  // Not revoked in this task: a browser that reads the blob on the next one finds
  // the URL gone and saves an empty file, which is the one outcome this path cannot
  // have. The `finally` is for the other outcome — a click that throws would
  // otherwise leave the blob alive for the lifetime of the tab.
  try {
    anchor.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
  }
}
