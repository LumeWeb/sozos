import {
  STAGE_NAMES,
  type Span,
  type StageName,
  type StageRollup
} from '@sozos/contracts'

function secondsOf(span: Span): number {
  return Math.max(0, span.endedAt - span.startedAt) / 1000
}

/**
 * The interval a stage's spans cover between them.
 *
 * Two rails of one stage overlap, and the run is only as long as the time they
 * were open, so overlapping spans are joined rather than added. A span of another
 * thread carries the page's clock, so the merge is over one timeline.
 */
function heldSeconds(spans: readonly Span[]): number {
  if (!spans.length) return 0
  const ordered = [...spans].sort(
    (left, right) => left.startedAt - right.startedAt
  )
  let held = 0
  let begun = ordered[0]!.startedAt
  let ended = ordered[0]!.endedAt
  for (const span of ordered.slice(1)) {
    if (span.startedAt <= ended) {
      ended = Math.max(ended, span.endedAt)
      continue
    }
    held += Math.max(0, ended - begun)
    begun = span.startedAt
    ended = span.endedAt
  }
  return (held + Math.max(0, ended - begun)) / 1000
}

/**
 * One row per stage that was measured.
 *
 * `seconds` is the interval the stage's spans cover, which is the time it held
 * the run and what a share of the run means. `railSeconds` is the same spans
 * summed, which is what the stage cost when the run was on two rails at once;
 * the rate divides the bytes by the wall time, because a rail-second is not a
 * second of the run.
 */
export function rollupSpans(spans: readonly Span[]): StageRollup[] {
  return STAGE_NAMES.flatMap((name) => {
    const mine = spans.filter((span) => span.name === name)
    if (!mine.length) return []
    const seconds = heldSeconds(mine)
    const railSeconds = mine.reduce((total, span) => total + secondsOf(span), 0)
    const bytes = mine.reduce((total, span) => total + span.bytes, 0)
    const sentBytes = mine.reduce((total, span) => total + span.sentBytes, 0)
    return [
      {
        name,
        spans: mine.length,
        bytes,
        sentBytes,
        seconds,
        railSeconds,
        bytesPerSecond: seconds > 0 ? bytes / seconds : 0,
        waitOnProducerSeconds:
          mine.reduce((total, span) => total + span.waitOnProducerMs, 0) / 1000,
        waitOnConsumerSeconds:
          mine.reduce((total, span) => total + span.waitOnConsumerMs, 0) / 1000,
        retries: mine.reduce(
          (total, span) => total + (span.labels.retries ?? 0),
          0
        )
      }
    ]
  })
}

/**
 * The best rate this stage reached, which is the ceiling it sat below.
 *
 * A stage on two rails moves both streams at once, so its best moment is the sum
 * of what was in flight then, not the best any one span did. Sweeping the two
 * ends of every span gives that sum without asking which spans overlapped: a span
 * adds its rate at its start and removes it at its end, and the running total is
 * the rate at that instant. An end is applied before a start at the same instant,
 * because two spans that meet there were not in flight together.
 */
export function bestRate(spans: readonly Span[], name: StageName): number {
  const edges: { at: number; delta: number }[] = []
  for (const span of spans) {
    if (span.name !== name || !(span.bytes > 0)) continue
    const seconds = secondsOf(span)
    if (!(seconds > 0)) continue
    const rate = span.bytes / seconds
    edges.push(
      { at: span.startedAt, delta: rate },
      { at: span.endedAt, delta: -rate }
    )
  }
  edges.sort((left, right) => left.at - right.at || left.delta - right.delta)
  let inFlight = 0
  let best = 0
  for (const edge of edges) {
    inFlight += edge.delta
    best = Math.max(best, inFlight)
  }
  return best
}
