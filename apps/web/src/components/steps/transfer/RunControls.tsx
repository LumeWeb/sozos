import { Button } from '@/components/ui/button'
import { RunPhase } from './run-figures'

/**
 * The two things a running copy lets you decide: wait, or carry on.
 *
 * A pause is honoured between files, so asking for one does not freeze the file
 * already streaming. While that file copies, the control says so and stays
 * disabled, and the way back out is beside it. Once the pause is in effect the
 * screen is no longer running, so a single button brings the rest of the plan
 * back.
 *
 * No cancel is offered. The engine's own way to stop a run is not reachable from
 * the migration context in this build, and leaving the screen while it copies is
 * the leave guard's question: a control that discarded a half-written import would
 * be a destruction nobody asked for.
 */
export function RunControls({
  phase,
  onPause,
  onContinue
}: {
  phase: RunPhase
  onPause: () => void
  onContinue: () => void
}) {
  if (phase === RunPhase.Running)
    return (
      <div className="mt-6 flex flex-wrap gap-2.75">
        <Button variant="soft" size="app" onClick={onPause}>
          Pause import
        </Button>
      </div>
    )

  if (phase === RunPhase.Pausing)
    return (
      <div className="mt-6 flex flex-wrap gap-2.75">
        <Button variant="soft" size="app" disabled>
          Pausing…
        </Button>
        <Button variant="soft" size="app" onClick={onContinue}>
          Keep importing
        </Button>
      </div>
    )

  if (phase === RunPhase.Paused)
    return (
      <div className="mt-6 flex flex-wrap gap-2.75">
        <Button variant="soft" size="app" onClick={onContinue}>
          Continue import
        </Button>
      </div>
    )

  return null
}
