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
 * Which stage held the run, derived from the numbers the report carries.
 *
 * The `file` stage is the run itself, and every other stage sits inside it, so
 * it is never named as the limiter. When nothing else was measured, the run is
 * reported as holding itself rather than described as fast.
 */
export function verdictFor(
  rollups: readonly StageRollup[],
  spans: readonly Span[],
  runSeconds: number,
  measuredInBackgroundTab = false
): PerformanceVerdict {
  const measured = rollups.filter(
    (stage) => stage.name !== 'file' && stage.seconds > 0
  )
  const held = [...measured].sort(
    (left, right) => right.seconds - left.seconds
  )[0]
  if (!held)
    return {
      limiter: 'file',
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
  const source = measured
    .filter(
      (stage) =>
        stage.name === 'provider-drain' || stage.name === 'provider-first-byte'
    )
    .sort((left, right) => right.bytesPerSecond - left.bytesPerSecond)[0]
  if (source && source.name !== held.name)
    explains.push(
      `the source delivered ${formatRate(source.bytesPerSecond)} over the same run`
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
