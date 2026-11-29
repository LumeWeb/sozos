import { Button } from '@/components/ui/button'
import { Decision } from '@sozos/contracts'
import type { ReviewChoices } from './review-choices'

/**
 * The buttons for one path.
 *
 * Which ones appear is the destination's answer: a destination that cannot replace a
 * file is not offered "Replace", and the sentence beside the list says what remains
 * to be done.
 */
export function DecisionControls({
  path,
  choices
}: {
  path: string
  choices: ReviewChoices
}) {
  const decision = choices.decisionFor(path)
  const { busy, capabilities, choose } = choices
  if (decision !== Decision.None)
    return (
      <div
        data-slot="decision-controls"
        className="flex shrink-0 flex-wrap gap-2"
      >
        <Button
          variant="soft"
          size="sm"
          disabled={busy}
          onClick={() => void choose(path, Decision.None)}
        >
          {decision === Decision.Skip ? 'Undo skip' : 'Undo replacement'}
        </Button>
      </div>
    )
  return (
    <div
      data-slot="decision-controls"
      className="flex shrink-0 flex-wrap gap-2"
    >
      <Button
        variant="soft"
        size="sm"
        disabled={busy}
        onClick={() => void choose(path, Decision.Skip)}
      >
        Skip file
      </Button>
      {capabilities.replace && (
        <Button
          variant="soft"
          size="sm"
          disabled={busy}
          onClick={() => void choose(path, Decision.Replace)}
        >
          Replace file
        </Button>
      )}
      {capabilities.version && (
        <Button
          variant="soft"
          size="sm"
          disabled={busy}
          onClick={() => void choose(path, Decision.Version)}
        >
          Add as another version
        </Button>
      )}
    </div>
  )
}
