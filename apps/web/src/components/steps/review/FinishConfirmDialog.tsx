import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { finishCopy } from './review-finish-copy'

/**
 * The question that spends the reminder.
 *
 * Finishing hides the saved import from the resume list, so it is asked in a
 * sentence that names which situation this is: files landed, or every file was
 * skipped. Declining leaves the reminder where it was.
 */
export function FinishConfirmDialog({
  open,
  onOpenChange,
  completed,
  skipped,
  blocked,
  busy,
  onConfirm
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  completed: number
  skipped: number
  blocked: number
  busy: boolean
  onConfirm: () => void
}) {
  const copy = finishCopy({ completed, skipped, blocked })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="finish-confirm">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription
            render={<div className="grid gap-3 [&>p]:leading-body" />}
          >
            {copy.body.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Not now
          </Button>
          <Button disabled={busy} onClick={onConfirm}>
            Finish and hide reminder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
