/** The tab's own surface for measuring a run, driven the way a person with a console does. */
import { createLogRecorder } from '@logtape/testing/recorder'
import { configureSync, resetSync } from '@logtape/logtape'
import { parseSpec } from '@sozos/diagnostics'
import { afterEach, expect, it, vi } from 'vitest'

// The parser is counted as well as run: what this file settles is how often the tab
// asks it, which is the work a copy of many files would otherwise repeat.
vi.mock('@sozos/diagnostics', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>()
  const { parseSpec: realParse } = real as { parseSpec: typeof parseSpec }
  return { ...real, parseSpec: vi.fn(realParse) }
})
import {
  beginPerfRun,
  collecting,
  downloadPerfReport,
  finishPerfRun,
  installPerf,
  notePerfIndexer,
  activeMeter,
  perfMeter,
  perfReport,
  rememberPerf,
  resetPerf
} from '@/lib/performance'

const original = `${window.location.pathname}${window.location.search}`

afterEach(() => {
  if (visibility) {
    visibility = undefined
    Reflect.deleteProperty(document, 'visibilityState')
  }
  window.history.replaceState({}, '', original)
  window.sessionStorage.removeItem('sozos:perf')
  window.localStorage.removeItem('sozos:perf')
  resetPerf()
  resetSync()
})

let visibility: DocumentVisibilityState | undefined

function setVisibility(state: DocumentVisibilityState) {
  visibility = state
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function hide() {
  setVisibility('hidden')
}

function show() {
  setVisibility('visible')
}

function askForIt() {
  window.history.replaceState({}, '', '/?perf=1')
}

it('collects only when the tab asked to be measured', () => {
  expect(collecting()).toBe(false)
  askForIt()
  expect(collecting()).toBe(true)
})

it('states a run that spent any of its time in a hidden tab', () => {
  askForIt()
  beginPerfRun()
  const commit = perfMeter().begin('commit', {}, { trace: 'a-file' })
  commit.move(2048)
  commit.end()
  // The tab goes to the background and comes back before the copy ends, so the
  // visibility at the moment the report is built says nothing about the run.
  hide()
  show()
  finishPerfRun()
  expect(perfReport()?.environment.visible).toBe(false)
})

it('leaves a run that stayed in front of the person unremarked', () => {
  askForIt()
  beginPerfRun()
  const commit = perfMeter().begin('commit', {}, { trace: 'a-file' })
  commit.move(2048)
  commit.end()
  finishPerfRun()
  expect(perfReport()?.environment.visible).toBe(true)
})

it('names the stage that held the run in one line at info', async () => {
  askForIt()
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  const commit = perfMeter().begin('commit', {}, { trace: 'a-file' })
  expect(commit).toBeTruthy()
  commit.move(2048)
  // A span of no duration would make every share a division by zero.
  await new Promise((resolve) => setTimeout(resolve, 15))
  commit.end()

  const report = perfReport()
  expect(report?.stages.map((stage) => stage.name)).toContain('commit')
  // The question a report exists to answer: which stage held the time.
  expect(report?.verdict.limiter).toBe('commit')
  finishPerfRun()

  const lines = logs.records
    .filter((record) => record.category.join('.') === 'sozos.perf')
    .map((record) => record.message.join(''))
  expect(lines.at(-1)).toMatch(/^commit held \d+% of the run/)
})

it('gives the console a handle that answers, downloads and resets', () => {
  installPerf()
  const handle = (
    globalThis as unknown as Record<
      string,
      {
        report(): unknown
        download(): void
        reset(): void
      }
    >
  )['__sozosPerf']
  expect(typeof handle?.report).toBe('function')
  expect(typeof handle?.download).toBe('function')

  askForIt()
  perfMeter().begin('provider-drain', {}, { trace: 'a-file' }).end()
  expect(handle?.report()).toBeTruthy()
  handle?.reset()
  expect(perfReport()).toBeUndefined()
})

it('answers with the finished run, not with what ran after it', () => {
  askForIt()
  notePerfIndexer('https://indexer.invalid')
  beginPerfRun()
  const file = perfMeter().begin(
    'file',
    { adapter: 'drive', host: 'drive.invalid' },
    { trace: 'a-file' }
  )
  file.move(1000)
  file.end()
  finishPerfRun()
  const finished = perfReport()

  // A preview pass commits after the copy, on the same writer and the same meter.
  const preview = perfMeter().begin('commit', {}, { trace: 'a-thumb' })
  preview.move(99)
  preview.end()

  expect(perfReport()).toEqual(finished)
  expect(perfReport()?.destination.indexer).toBe('indexer.invalid')
})

it('states the run’s own length when measurement begins mid-copy', async () => {
  // Nothing was measuring when the copy began.
  beginPerfRun()
  await new Promise((resolve) => setTimeout(resolve, 15))
  // A spec that asks for this category turns collection on while the copy runs, so
  // the first span arrives long after the run started.
  window.localStorage.setItem('sozos:log', 'sozos.perf=debug')
  try {
    perfMeter().begin('commit', {}, { trace: 'a-file' }).end()
    expect(finishPerfRun()).toBe(true)
    // A zero-length run beside a trace that draws a run is a report that lies about
    // the run it is handed over with.
    expect(perfReport()?.run.seconds).toBeGreaterThan(0)
  } finally {
    window.localStorage.removeItem('sozos:log')
  }
})

it('answers for the run that just ended, not the one before it', () => {
  askForIt()
  beginPerfRun()
  perfMeter().begin('commit', {}, { trace: 'a-file' }).end()
  expect(finishPerfRun()).toBe(true)

  // Collection is turned off and another copy runs: this tab has no report of it,
  // and the one from the earlier copy must not answer for it.
  window.history.replaceState({}, '', '/')
  rememberPerf('?perf=0')
  beginPerfRun()
  expect(finishPerfRun()).toBe(false)
})

it('answers whether a run left a report, from the run’s own end', () => {
  askForIt()
  beginPerfRun()
  perfMeter().begin('commit', {}, { trace: 'a-file' }).end()
  // The answer is the freeze: a run that threw still ends here, so a copy that
  // stopped early is answered the same way as one that finished.
  expect(finishPerfRun()).toBe(true)
  // A second run starts over, and has nothing to hand over yet.
  beginPerfRun()
  expect(finishPerfRun()).toBe(false)
})

/** The object URLs the browser was told to drop, in the order it was told. */
const dropped: string[] = []

it('hands the file over before dropping the address it was read from', async () => {
  askForIt()
  beginPerfRun()
  perfMeter().begin('file', { adapter: 'drive' }, { trace: 'a-file' }).end()
  finishPerfRun()

  const made: Blob[] = []
  const realUrl = URL.createObjectURL
  const realRevoke = URL.revokeObjectURL
  const duringClick: { attached: boolean; dropped: number }[] = []
  const realClick = HTMLAnchorElement.prototype.click
  URL.createObjectURL = (blob: Blob) => {
    made.push(blob)
    return 'blob:sozos-perf'
  }
  dropped.length = 0
  URL.revokeObjectURL = (url: string) => {
    dropped.push(url)
  }
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    // A browser reads the blob after the handler returns, so the address has to
    // outlive the press and the anchor has to be in the document it is pressed in.
    duringClick.push({ attached: this.isConnected, dropped: dropped.length })
  }
  try {
    downloadPerfReport()
    await vi.waitFor(() => expect(dropped).toContain('blob:sozos-perf'))
  } finally {
    URL.createObjectURL = realUrl
    URL.revokeObjectURL = realRevoke
    HTMLAnchorElement.prototype.click = realClick
  }
  expect(duringClick).toEqual([{ attached: true, dropped: 0 }])
})

it('writes the file from a press, not only from the console', async () => {
  askForIt()
  beginPerfRun()
  perfMeter().begin('file', { adapter: 'drive' }, { trace: 'a-file' }).end()
  finishPerfRun()

  const made: Blob[] = []
  const realUrl = URL.createObjectURL
  URL.createObjectURL = (blob: Blob) => {
    made.push(blob)
    return 'blob:sozos-perf'
  }
  try {
    downloadPerfReport()
  } finally {
    URL.createObjectURL = realUrl
  }
  const parsed = JSON.parse((await made[0]!.text()) as string) as {
    report: { version: number }
    traceEvents: unknown[]
  }
  expect(parsed.report.version).toBe(3)
  expect(parsed.traceEvents.length).toBeGreaterThan(0)
})

it('writes one file from a run that ended early, stating that run alone', async () => {
  askForIt()
  beginPerfRun()
  const file = perfMeter().begin(
    'file',
    { adapter: 'drive' },
    { trace: 'a-file' }
  )
  file.move(1000)
  file.end()

  const made: Blob[] = []
  const realUrl = URL.createObjectURL
  URL.createObjectURL = (blob: Blob) => {
    made.push(blob)
    return 'blob:sozos-perf'
  }
  try {
    downloadPerfReport()
  } finally {
    URL.createObjectURL = realUrl
  }
  const parsed = JSON.parse((await made[0]!.text()) as string) as {
    report: { run: { files: number; bytes: number } }
    traceEvents: { name: string; ph: string }[]
  }
  expect(parsed.report.run).toMatchObject({ files: 1, bytes: 1000 })
  expect(
    parsed.traceEvents
      .filter((event) => event.ph === 'X')
      .map((event) => event.name)
  ).toEqual(['file'])
})

it('states the run total rather than the largest stage', () => {
  askForIt()
  beginPerfRun()
  for (const [trace, bytes] of [
    ['first', 1000],
    ['second', 500]
  ] as const) {
    const file = perfMeter().begin('file', { adapter: 'drive' }, { trace })
    file.move(bytes)
    file.end()
  }
  expect(perfReport()?.run).toMatchObject({ files: 2, bytes: 1500 })
})

it('starts a second run with nothing from the first', () => {
  askForIt()
  beginPerfRun()
  perfMeter().begin('commit', {}, { trace: 'a-file' }).end()
  finishPerfRun()
  beginPerfRun()
  expect(perfReport()).toBeUndefined()
})

it('downloads the trace of the run it states, not what ran after it', async () => {
  askForIt()
  installPerf()
  beginPerfRun()
  const file = perfMeter().begin(
    'file',
    { adapter: 'drive' },
    { trace: 'a-file' }
  )
  file.move(1000)
  file.end()
  finishPerfRun()
  // A preview pass commits after the copy, on the same meter.
  perfMeter().begin('commit', {}, { trace: 'a-thumb' }).end()

  const handle = (
    globalThis as unknown as Record<string, { download(): void }>
  )['__sozosPerf']!
  const made: Blob[] = []
  const realUrl = URL.createObjectURL
  URL.createObjectURL = (blob: Blob) => {
    made.push(blob)
    return 'blob:sozos-perf'
  }
  try {
    handle.download()
  } finally {
    URL.createObjectURL = realUrl
  }
  const parsed = JSON.parse((await made[0]!.text()) as string) as {
    traceEvents: { name: string; ph: string }[]
  }
  // The file is one document: the trace and the report inside it describe the same
  // run, so neither can be ahead of the other.
  expect(
    parsed.traceEvents
      .filter((event) => event.ph === 'X')
      .map((event) => event.name)
  ).toEqual(['file'])
})

it('states one file when its read needed two attempts', () => {
  askForIt()
  beginPerfRun()
  // The first attempt read part of the file and failed, so the file opens twice
  // under one trace.
  const first = perfMeter().begin(
    'file',
    { adapter: 'drive' },
    { trace: 'a-file' }
  )
  first.move(400)
  first.end()
  const again = perfMeter().begin(
    'file',
    { adapter: 'drive' },
    { trace: 'a-file' }
  )
  again.move(1000)
  again.end()
  expect(perfReport()?.run).toMatchObject({ files: 1, bytes: 1000 })
})

it('settles what the tab wants once, not once per read', () => {
  // Without the flag the answer comes from the spec, which is parsed from storage.
  window.history.replaceState({}, '', '/')
  vi.mocked(parseSpec).mockClear()
  for (let read = 0; read < 50; read += 1) activeMeter()
  // The answer is settled from the tab's state, which does not change between
  // reads, and parsing the spec is work a copy of many files would repeat.
  expect(vi.mocked(parseSpec)).toHaveBeenCalledTimes(1)
})

it('follows the tab when what it asks for changes', () => {
  expect(collecting()).toBe(false)
  askForIt()
  expect(collecting()).toBe(true)
  window.history.replaceState({}, '', '/')
  expect(collecting()).toBe(false)
  // The spec is the lens that stays on, so a change to it is a change of answer.
  window.localStorage.setItem('sozos:log', 'sozos.perf=debug')
  try {
    expect(collecting()).toBe(true)
  } finally {
    window.localStorage.removeItem('sozos:log')
  }
  expect(collecting()).toBe(false)
})

it('keeps measuring after the address bar is put back', () => {
  window.history.replaceState({}, '', '/?perf=1')
  rememberPerf(window.location.search)
  // A sign-in return scrubs the search, and the copy it leads to is the one the
  // report exists to explain.
  window.history.replaceState({}, '', '/')
  expect(collecting()).toBe(true)
  expect(activeMeter()).toBeTruthy()
})

it('keeps the answer for this tab, not for every visit after it', () => {
  window.history.replaceState({}, '', '/?perf=1')
  rememberPerf(window.location.search)
  // A session that was measured once does not measure the next one, which nobody
  // asked about.
  expect(window.sessionStorage.getItem('sozos:perf')).toBe('1')
  expect(window.localStorage.getItem('sozos:perf')).toBeNull()
})

it('stops measuring when the tab is opened asking not to', () => {
  window.sessionStorage.setItem('sozos:perf', '1')
  window.history.replaceState({}, '', '/?perf=0')
  rememberPerf(window.location.search)
  expect(collecting()).toBe(false)
})
