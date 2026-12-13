import { Button } from '@/components/ui/button'
import { many } from '@/lib/many'
import { ROW_CLASS } from './row-class'

/**
 * How much of a reading has arrived, and the way to end it.
 *
 * A folder can take a while to read, and everything read so far is kept, so the
 * count is the answer to "is this worth waiting for" and Stop is the answer to "no".
 * The strip is drawn the moment a reading starts, at zero files, because a reading
 * with nothing to show yet is exactly when a person wonders whether anything is
 * happening.
 */
export function ReadingStrip({
  files,
  onStop
}: {
  /** Files read so far, which the screen paints once a frame. */
  files: number
  onStop: () => void
}) {
  return (
    <div className={`${ROW_CLASS} border-accent-line bg-panel-soft`}>
      <span className="min-w-0">
        <b className="block truncate text-sm font-bold">
          Reading… {many(files, 'file')}
        </b>
        <small className="block text-xs text-ink-faint">
          Everything read so far is kept.
        </small>
      </span>
      <Button type="button" variant="plain" size="sm" onClick={onStop}>
        Stop
      </Button>
    </div>
  )
}
