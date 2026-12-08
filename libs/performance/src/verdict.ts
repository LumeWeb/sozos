import { STAGE, STAGE_NAMES } from '@sozos/contracts'
import type {
  PerformanceVerdict,
  Span,
  StageName,
  StageRollup
} from '@sozos/contracts'
import { formatRate, formatSeconds } from './format'
import { bestRate } from './rollup'

/** A stage is saturated when it is already running at its own best. */
const SATURATED_AT = 0.8

/** Two stages within this share are both named, since one number would mislead. */
const TIED_WITHIN = 0.1

/**
 * The stage after `name` that was measured, in the order bytes pass through.
 *
 * A stage that spends most of its time waiting for its consumer is holding the
 * run open without capping it, and the one it waits for is the next stage down
 * the pipeline that ran.
 */
function downstreamOf(
  name: StageName,
  measured: readonly StageRollup[]
): StageRollup | undefined {
  const at = STAGE_NAMES.indexOf(name)
  return measured
    .filter((stage) => STAGE_NAMES.indexOf(stage.name) > at)
    .sort(
      (left, right) =>
        STAGE_NAMES.indexOf(left.name) - STAGE_NAMES.indexOf(right.name)
    )[0]
}

/**
 * A stage that spent most of its rail time waiting for its consumer.
 *
 * The wait is summed over every span, so it is compared with the time those spans
 * spent on their rails rather than with the interval they cover: on two rails the
 * merged time is half the rail time, and comparing the two would call a stage
 * blocked that had barely waited.
 */
function blockedDownstream(stage: StageRollup): boolean {
  return (
    stage.waitOnConsumerSeconds > 0 &&
    stage.waitOnConsumerSeconds > stage.railSeconds / 2
  )
}

/**
 * Which stage held the run, derived from the numbers the report carries.
 *
 * The `file` stage is the run itself, and every other stage sits inside it, so
 * it is never named as the limiter. When nothing else was measured, the run is
 * reported as holding itself rather than described as fast.
 *
 * A stage can hold the run open while waiting for its consumer: on two rails the
 * reader is blocked for as long as the writer takes, so its own span covers most
 * of the run without anything inside it being the reason. That stage is named as
 * the one waiting, and the limiter is the stage it waited for.
 */
export function verdictFor(
  rollups: readonly StageRollup[],
  spans: readonly Span[],
  runSeconds: number,
  measuredInBackgroundTab = false
): PerformanceVerdict {
  const measured = rollups.filter(
    (stage) => stage.name !== STAGE.file && stage.seconds > 0
  )
  const ranked = [...measured].sort(
    (left, right) => right.seconds - left.seconds
  )
  const longest = ranked[0]
  if (!longest)
    return {
      limiter: STAGE.file,
      share: 1,
      saturated: false,
      // Nothing below the run was measured, and a slowed run is still worth the
      // one reason the report knows for it.
      explains: [
        ...(measuredInBackgroundTab
          ? ['this was measured in a background tab, which the browser slows']
          : []),
        'no stage below the run was measured, so the report names the run'
      ]
    }

  const blocked = blockedDownstream(longest)
    ? downstreamOf(longest.name, measured)
    : undefined
  const held = blocked ?? longest

  const total = Math.max(runSeconds, held.seconds)
  const share = total > 0 ? Math.min(1, held.seconds / total) : 0
  const runnerUp = measured.find(
    (stage) =>
      stage.name !== held.name &&
      stage.seconds >= held.seconds * (1 - TIED_WITHIN)
  )
  const ceiling = bestRate(spans, held.name)
  const saturated = ceiling > 0 && held.bytesPerSecond >= ceiling * SATURATED_AT

  const explains = [
    ...(measuredInBackgroundTab
      ? ['this was measured in a background tab, which the browser slows']
      : []),
    held.bytesPerSecond > 0
      ? `${held.name} held ${Math.round(share * 100)}% of the run, at ${formatRate(held.bytesPerSecond)}`
      : `${held.name} held ${Math.round(share * 100)}% of the run`
  ]
  // A stage that was open while blocked is worth a sentence whatever rank it
  // takes: it says the pipeline had bytes it could not hand over.
  const waiting = measured
    .filter((stage) => stage.name !== held.name && blockedDownstream(stage))
    .sort(
      (left, right) => right.waitOnConsumerSeconds - left.waitOnConsumerSeconds
    )[0]
  if (waiting)
    explains.push(
      `${waiting.name} waited on it for ${formatSeconds(waiting.waitOnConsumerSeconds)} across ${formatSeconds(waiting.railSeconds)} on its rails`
    )
  const source = measured
    .filter(
      (stage) =>
        stage.name === STAGE.providerDrain ||
        stage.name === STAGE.providerFirstByte
    )
    .sort((left, right) => right.bytesPerSecond - left.bytesPerSecond)[0]
  if (source && source.name !== held.name)
    explains.push(
      `the source delivered ${formatRate(source.bytesPerSecond)} over the same run`
    )
  // A slab leaves the device as many shards, so a destination that measured what
  // it sent states more than the files hold. The multiplier is the difference
  // between a slow uplink and the cost of the layout.
  const sender = measured
    .filter((stage) => stage.sentBytes > 0 && stage.bytes > 0)
    .sort((left, right) => right.sentBytes - left.sentBytes)[0]
  if (sender && sender.sentBytes > sender.bytes)
    explains.push(
      `the destination received ${(sender.sentBytes / sender.bytes).toFixed(1)}× the bytes the files hold`
    )
  // A stage can hold the run without moving a byte, and a best of zero is not a
  // ceiling it sat below, so that case is stated rather than compared.
  if (ceiling === 0)
    explains.push(
      held.bytes > 0
        ? 'this stage moved bytes but no span yielded a measurable rate, so the report states no ceiling for it'
        : 'no span of this stage moved bytes, so the report states no ceiling for it'
    )
  else
    explains.push(
      saturated
        ? `this stage reached its own best rate of ${formatRate(ceiling)}, so the ceiling is the stage`
        : `this stage sat below its own best of ${formatRate(ceiling)}, so something inside it waits`
    )
  // The label counts the attempts a stage needed again, whatever the stage does,
  // so the sentence names no kind of work the stage may not perform.
  if (held.retries > 0)
    explains.push(
      `${held.retries} ${held.retries === 1 ? 'attempt was a retry' : 'attempts were retries'} in this stage`
    )
  if (
    held.waitOnConsumerSeconds > held.waitOnProducerSeconds &&
    held.waitOnConsumerSeconds > 0
  )
    explains.push(
      `it spent ${formatSeconds(held.waitOnConsumerSeconds)} waiting for its own consumer`
    )
  if (
    held.waitOnProducerSeconds > held.waitOnConsumerSeconds &&
    held.waitOnProducerSeconds > 0
  )
    explains.push(
      `it spent ${formatSeconds(held.waitOnProducerSeconds)} waiting for its producer`
    )

  return {
    limiter: held.name,
    share,
    ...(runnerUp ? { alsoHeld: runnerUp.name as StageName } : {}),
    ...(ceiling > 0 ? { ceilingBytesPerSecond: ceiling } : {}),
    saturated,
    explains
  }
}
