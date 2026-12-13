/**
 * A running count reported as often as a screen can draw it.
 *
 * A walk reports every file it reads, and setting state for each one would spend the
 * walk's time on renders nobody sees: the screen can paint once per frame, so the
 * newest count is shown at that boundary and the counts in between are skipped, not
 * lost. The returned function carries `cancel`, for a reading that ended before its
 * last frame arrived.
 */
export interface FrameProgress {
  (count: number): void
  /** Drops the count waiting for the next frame. */
  cancel: () => void
}

export function frameProgress(report: (count: number) => void): FrameProgress {
  let waiting = 0
  let frame = 0
  const show = () => {
    frame = 0
    report(waiting)
  }
  const progress = ((count: number) => {
    waiting = count
    if (frame) return
    frame = requestAnimationFrame(show)
  }) as FrameProgress
  progress.cancel = () => {
    if (!frame) return
    cancelAnimationFrame(frame)
    frame = 0
  }
  return progress
}
