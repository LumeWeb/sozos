import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  REVIEW_MODE_COPY,
  startConfirmBody,
  type ReviewMode
} from './review-mode'

/**
 * The last question before the first block.
 *
 * Starting is the press this screen exists for, so it asks once more in a
 * sentence rather than in a checkbox: what will be copied, and where. The
 * sentence is the mode's, because a preview resume copies no original.
 */
export function StartConfirmDialog({
  mode,
  open,
  onOpenChange,
  pending,
  destination,
  busy,
  onConfirm
}: {
  mode: ReviewMode
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Files a run would copy from here. */
  pending: number
  /** The app the files land in, as the destination names itself. */
  destination: string
  busy: boolean
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="start-confirm">
        <DialogHeader>
          <DialogTitle>{REVIEW_MODE_COPY[mode].confirmTitle}</DialogTitle>
          <DialogDescription
            render={<div className="grid gap-3 [&>p]:leading-body" />}
          >
            {startConfirmBody(mode, { pending, destination }).map(
              (sentence) => (
                <p key={sentence}>{sentence}</p>
              )
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={onConfirm}>
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
