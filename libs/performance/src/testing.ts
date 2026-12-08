import { STAGE } from '@sozos/contracts'
import type { PerformanceReport, SpanLabels } from '@sozos/contracts'
import type { Profile } from './profile'
import { buildReport } from './report'
import { createProfile } from './profile'

/**
 * A run with a known answer, used to prove the instrument rather than the app.
 *
 * Each stage does real work at a stated pace: a source that emits at a rate, a
 * hand-off that stalls for a stated time, and a commit that takes a stated time.
 * A report built from it has to name the stage the case made slow, which is the
 * only way to know that a verdict names the limiter rather than the last stage
 * that happened to close.
 */
export interface CalibrationCase {
  bytes: number
  sourceBytesPerSecond: number
  /** Stated instead of a duration when the destination is capped at a rate. */
  destinationBytesPerSecond?: number
  commitSeconds: number
  handoffStallSeconds?: number
  /** Attempts the file had already cost, as a source that refused its first read would. */
  retries?: number
}

const CHUNK = 1024

async function pace(chunks: number, bytesPerSecond: number): Promise<void> {
  const seconds = (chunks * CHUNK) / bytesPerSecond
  await new Promise((resolve) =>
    setTimeout(resolve, Math.round(seconds * 1000))
  )
}

function source(
  bytes: number,
  bytesPerSecond: number
): ReadableStream<Uint8Array> {
  const chunks = Math.ceil(bytes / CHUNK)
  let sent = 0
  let paced = false
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (sent >= chunks) {
          controller.close()
          return
        }
        // The pace is one deliberate wait for the whole body, so the case states a
        // rate it can reason about without depending on timer granularity per chunk.
        if (!paced) {
          paced = true
          await pace(chunks, bytesPerSecond)
        }
        const size = Math.min(CHUNK, bytes - sent * CHUNK)
        controller.enqueue(new Uint8Array(size))
        sent += 1
      }
    },
    { highWaterMark: 0 }
  )
}

const labels: SpanLabels = { adapter: 'calibration', host: 'fixture.invalid' }

export async function calibrateCase(
  calibration: CalibrationCase
): Promise<PerformanceReport> {
  const meter = createProfile({ log: false })
  return run(calibration, meter, () => meter.spans())
}

/** The same work, twice, so what the instrument costs can be stated as a number. */
function commitSecondsOf(calibration: CalibrationCase): number {
  const rate = calibration.destinationBytesPerSecond
  return rate ? calibration.bytes / rate : calibration.commitSeconds
}

async function run(
  calibration: CalibrationCase,
  // No meter at all is the off path: the calls that record are skipped rather than
  // made against a recorder that keeps nothing.
  meter: Profile | undefined,
  spans: () => ReturnType<Profile['spans']>
): Promise<PerformanceReport> {
  const startedAt = Date.now()
  const stream = source(calibration.bytes, calibration.sourceBytesPerSecond)
  const file = meter?.begin(
    'file',
    {
      ...labels,
      ...(calibration.retries ? { retries: calibration.retries } : {})
    },
    { trace: 'calibration' }
  )
  const read = meter?.begin(STAGE.providerDrain, labels, {
    trace: 'calibration'
  })
  const reader = stream.getReader()
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream hands out bytes in order
    const part = await reader.read()
    if (part.done) break
    read?.move(part.value.byteLength)
    file?.move(part.value.byteLength)
  }
  read?.end()
  // The hand-off moves the same bytes on its own time, which is how a slowdown on
  // that side stays separable from a slow source: the two never share a clock.
  const stallSeconds = calibration.handoffStallSeconds
  if (stallSeconds) {
    const handoff = meter?.begin(
      STAGE.slabHandoff,
      {},
      { trace: 'calibration' }
    )
    handoff?.move(calibration.bytes)
    await new Promise((resolve) => setTimeout(resolve, stallSeconds * 1000))
    handoff?.end()
  }
  const commit = meter?.begin(STAGE.commit, {}, { trace: 'calibration' })
  commit?.move(calibration.bytes)
  const commitSeconds = commitSecondsOf(calibration)
  await new Promise((resolve) => setTimeout(resolve, commitSeconds * 1000))
  commit?.end()
  file?.end()
  const seconds = (Date.now() - startedAt) / 1000
  return buildReport({
    run: { files: 1, bytes: calibration.bytes, seconds },
    environment: {
      cores: 1,
      memory: 'unreported',
      saveData: false,
      visible: true
    },
    spans: spans(),
    provider: { adapter: 'calibration', host: 'fixture.invalid' },
    destination: { indexer: 'fixture.invalid' },
    device: { rails: 1, uploadSlabs: 1 }
  })
}
