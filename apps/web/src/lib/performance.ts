import { getLogger } from '@logtape/logtape'
import type { Meter, PerformanceReport, Span } from '@sozos/contracts'
import { parseSpec } from '@sozos/diagnostics'
import {
  absentProfile,
  buildReport,
  createProfile,
  runFiles,
  traceFor,
  type Profile
} from '@sozos/performance'
import { deviceLanes } from './lanes'

const log = getLogger(['sozos', 'perf'])

/**
 * Where a tab that asked to be measured keeps the answer.
 *
 * The tab's own storage, not the browser's: the answer has to outlive a sign-in
 * return, which keeps the tab, and it should not outlive the tab.
 */
const PERF_KEY = 'sozos:perf'

/** What the tab asked for, by URL or by the spec it remembered. */
function asked(): URLSearchParams {
  return new URLSearchParams(globalThis.location?.search ?? '')
}

function storedSpec(): string {
  return globalThis.localStorage?.getItem('sozos:log') ?? ''
}

function storedPerf(): string {
  return globalThis.sessionStorage?.getItem(PERF_KEY) ?? ''
}

/**
 * Whether this tab measures itself.
 *
 * The URL is for one debugging session and the spec is for a lens that stays on:
 * `?perf=1` collects even when nothing is being logged, because a measurement is
 * useful without its output, and a spec that asks for `sozos.perf` at debug has
 * already said the lines are wanted.
 */
function specAsks(spec: string): boolean {
  return parseSpec(spec).entries.some((entry) => {
    const named = entry.category.join('.')
    const asks =
      entry.category.length === 0 ||
      named === 'sozos.perf' ||
      'sozos.perf'.startsWith(`${named}.`)
    return asks && (entry.level === 'debug' || entry.level === 'trace')
  })
}

/**
 * What this tab wants, settled once per change.
 *
 * The meter is read on the copy's hot path, once per read attempt and per commit,
 * while the answer only changes when the URL or the stored spec does. Both are
 * compared as text, so reading local storage and parsing the spec happen when
 * something changed rather than once per file.
 */
let settled:
  | {
      search: string
      spec: string
      perf: string
      collects: boolean
      logs: boolean
    }
  | undefined

/**
 * Writes down what the tab asked about measuring.
 *
 * The search is the least durable place to keep the answer: the app scrubs it on a
 * sign-in return and every provider connect is one, so a tab opened with `?perf=1`
 * would stop measuring at the moment there is something to measure.
 */
export function rememberPerf(search: string): void {
  const asks = new URLSearchParams(search).get('perf')
  try {
    if (asks === '1') globalThis.sessionStorage?.setItem(PERF_KEY, '1')
    if (asks === '0') globalThis.sessionStorage?.removeItem(PERF_KEY)
  } catch {
    /* a browser with no storage measures this page only */
  }
}

function decision(): { collects: boolean; logs: boolean } {
  const search = globalThis.location?.search ?? ''
  const spec = storedSpec()
  const perf = storedPerf()
  if (
    settled?.search === search &&
    settled.spec === spec &&
    settled.perf === perf
  )
    return settled
  const logs = specAsks(spec)
  settled = {
    search,
    spec,
    perf,
    // A measurement is useful without its output, so `?perf=1` collects without
    // logging; only a spec that asks for `sozos.perf` writes a line per span.
    collects: asked().get('perf') === '1' || perf === '1' || logs,
    logs
  }
  return settled
}

export function collecting(): boolean {
  return decision().collects
}

let profile: Profile | undefined
let startedAt: number | undefined
/** The run a finished report states, with the spans it was built from. */
let ended: { report: PerformanceReport; spans: readonly Span[] } | undefined
let indexer: string | undefined

/** Where the destination is, so a report names the indexer rather than a host. */
export function notePerfIndexer(endpoint: string | undefined): void {
  if (!endpoint) {
    indexer = undefined
    return
  }
  try {
    indexer = new URL(endpoint).host
  } catch {
    indexer = undefined
  }
}

/**
 * The meter a seam writes to, and nothing at all when the tab is not measuring.
 *
 * An absent meter keeps the copy path out of the measurement entirely: the writer
 * sends no trace, so the worker builds no profile and records nothing.
 */
export function activeMeter(): Meter | undefined {
  if (!collecting()) return undefined
  profile ??= createProfile({ log: decision().logs })
  return profile
}

/** The same meter as a value, for a caller that has no absent-meter branch. */
export function perfMeter(): Meter {
  return activeMeter() ?? absentProfile
}

/**
 * Whether the tab was hidden at any point while the run was measured.
 *
 * The report is built when the copy ends, and a person who left the tab and came
 * back before it finished would otherwise be described by the visibility of the
 * moment they returned. A run that was throttled for any part of its life is a run
 * the browser slowed, so one hidden moment is enough.
 */
let hiddenWhileRunning = false
let watchingVisibility = false

function noteVisibility() {
  if (globalThis.document?.visibilityState === 'hidden')
    hiddenWhileRunning = true
}

export function beginPerfRun(): void {
  // One run is measured alone: spans from an earlier copy and from a preview pass
  // would otherwise answer for a copy they were not part of, and a report left by
  // the last run must not answer for this one.
  //
  // The clock starts here whether or not anything is measuring, because a spec that
  // asks for this category while the copy runs can turn collection on late, and a
  // report of that run still states the run's length rather than zero.
  profile?.reset()
  startedAt = Date.now()
  ended = undefined
  hiddenWhileRunning = globalThis.document?.visibilityState === 'hidden'
  if (!watchingVisibility && globalThis.document) {
    watchingVisibility = true
    globalThis.document.addEventListener('visibilitychange', noteVisibility)
  }
}

function environment() {
  const hardware = globalThis.navigator as
    (Navigator & { deviceMemory?: number }) | undefined
  const connection = (hardware as { connection?: { saveData?: boolean } })
    ?.connection
  return {
    cores: hardware?.hardwareConcurrency ?? 1,
    memory: hardware?.deviceMemory ?? ('unreported' as const),
    saveData: connection?.saveData ?? false,
    visible: !hiddenWhileRunning
  }
}

function ends() {
  const lanes = deviceLanes()
  return { rails: lanes.rails, uploadSlabs: lanes.uploadSlabs }
}

/**
 * The report a run leaves behind, built from what was measured.
 *
 * Bytes are the sum of the files' own spans, which is the payload the copy moved,
 * counted once per file however many attempts its read needed. A run with no file
 * span falls back to the largest stage, because stages overlap and a sum there
 * would count the same bytes several times.
 */
export function perfReport(): PerformanceReport | undefined {
  // A finished run keeps the report it produced, so a download after previews or
  // after a second copy answers for the copy that prompted it.
  if (ended) return ended.report
  const spans = profile?.spans() ?? []
  if (!spans.length) return undefined
  return reportOf(spans)
}

/** The report those spans state, so one snapshot answers for one document. */
function reportOf(spans: readonly Span[]): PerformanceReport {
  const seconds = startedAt ? (Date.now() - startedAt) / 1000 : 0
  const moved = runFiles(spans)
  // A run without a file span is stated by the largest stage, because stages
  // overlap and a sum would count the same bytes twice.
  const bytes = moved.files
    ? moved.bytes
    : spans.reduce((most, span) => Math.max(most, span.bytes), 0)
  const lanes = ends()
  const hosts = spans.flatMap((span) =>
    span.labels.host ? [span.labels.host] : []
  )
  return buildReport({
    run: {
      files: moved.files,
      bytes,
      seconds
    },
    environment: environment(),
    spans,
    provider: {
      adapter: spans.find((span) => span.labels.adapter)?.labels.adapter,
      host: hosts[0]
    },
    destination: { indexer },
    device: { rails: lanes.rails, uploadSlabs: lanes.uploadSlabs }
  })
}

/**
 * One line at the end of a run, naming the stage that held the time.
 *
 * Answers whether the run left a report, so the screen that offers it reads a value
 * React can see rather than the module's own state.
 */
export function finishPerfRun(): boolean {
  // The spans are frozen with the report, because the file this run writes holds
  // both: a trace taken later would draw a run the report does not state.
  const measured = profile?.spans() ?? []
  if (!measured.length) return false
  // Built from these spans rather than from what the module already holds, so the
  // report and the trace it is frozen beside describe one run.
  const report = reportOf(measured)
  ended = { report, spans: [...measured] }
  const { limiter, share, alsoHeld } = report.verdict
  log.info(
    `${limiter} held ${Math.round(share * 100)}% of the run${
      alsoHeld ? `, with ${alsoHeld} close behind` : ''
    } across ${report.run.files} file(s) and ${report.run.bytes} bytes`
  )
  return true
}

/**
 * Writes the run as one file: the trace a profiler opens, with the report beside it.
 *
 * The format is the one Chrome and Perfetto read, so no reader is invented, and the
 * file stays on the machine that asked for it.
 */
export function downloadPerfReport(): void {
  // One snapshot answers for one document: the trace and the report inside it must
  // state the same spans, or a profiler draws a run the report does not describe.
  const spans = ended?.spans ?? profile?.spans() ?? []
  const report = ended?.report ?? (spans.length ? reportOf(spans) : undefined)
  if (!report) return
  const file = {
    traceEvents: traceFor(spans).traceEvents,
    report
  }
  const blob = new Blob([JSON.stringify(file, null, 2)], {
    type: 'application/json'
  })
  const url = URL.createObjectURL(blob)
  const anchor = globalThis.document.createElement('a')
  anchor.href = url
  anchor.download = 'sozos-perf.json'
  // A press is followed by a read: the anchor is in the document so the browser
  // treats it as one, and the address is dropped in a later task, after the file
  // has been taken from it.
  anchor.style.display = 'none'
  globalThis.document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** Collection for this tab starts over, so the next run is measured alone. */
export function resetPerf(): void {
  profile?.reset()
  startedAt = undefined
  ended = undefined
  hiddenWhileRunning = false
}

interface PerfHandle {
  report(): PerformanceReport | undefined
  download(): void
  reset(): void
}

/**
 * The console handle a debugging session uses.
 *
 * It is installed whether or not anything is being measured, so a session that
 * forgot `?perf=1` can turn it on by reloading rather than by wondering why the
 * handle is missing.
 */
export function installPerf(): void {
  // The name is a property on the global object, reached as a key because the
  // handle is not part of the DOM's vocabulary.
  const target = globalThis as unknown as Record<string, PerfHandle>
  target['__sozosPerf'] = {
    report: perfReport,
    download: downloadPerfReport,
    reset: resetPerf
  }
}
