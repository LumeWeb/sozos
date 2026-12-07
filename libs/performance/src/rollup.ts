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
 * One row per stage that was measured.
 *
 * Seconds are summed across spans, so a stage that ran on two rails at once
 * reports the time it held rather than the time it took, which is what a share
 * of the run means.
 */
export function rollupSpans(spans: readonly Span[]): StageRollup[] {
  return STAGE_NAMES.flatMap((name) => {
    const mine = spans.filter((span) => span.name === name)
    if (!mine.length) return []
    const seconds = mine.reduce((total, span) => total + secondsOf(span), 0)
    const bytes = mine.reduce((total, span) => total + span.bytes, 0)
    return [
      {
        name,
        spans: mine.length,
        bytes,
        seconds,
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

/** The rate one span reached, which is the best this stage has shown. */
export function bestRate(spans: readonly Span[], name: StageName): number {
  return spans
    .filter((span) => span.name === name && span.bytes > 0)
    .reduce((best, span) => {
      const seconds = secondsOf(span)
      return seconds > 0 ? Math.max(best, span.bytes / seconds) : best
    }, 0)
}
