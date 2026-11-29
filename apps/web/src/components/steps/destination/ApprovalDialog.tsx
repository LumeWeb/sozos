import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'

export type ApprovalDialogProps = {
  open: boolean
  appName: string
  providerName: string
  /** The provider owns the approval page and is waiting for the person. */
  waiting: boolean
  /** The approval page can be shown inside the dialog. */
  canEmbed: boolean
  approvalTabOpened: boolean
  approvalUrl: string
  error: string
  onOpenChange: (open: boolean) => void
  onOpenApproval: () => void
  onCancel: () => void
}

/** The panel's own measure: an embedded approval needs the room, a tab prompt does not. */
const wide = 'max-w-page sm:max-w-page'
const narrow = 'max-w-sheet sm:max-w-sheet'

const waitingPanel =
  'flex min-h-36.25 items-center gap-4 rounded-lg bg-muted p-5.5 leading-normal text-ink-strong [&_small]:mt-1.5 [&_small]:block [&_small]:text-xs [&_small]:leading-normal [&_small]:text-muted-foreground [&_strong]:block [&_strong]:text-sm'

const spinner =
  'size-6 flex-none animate-approval-spin rounded-full border-3 border-spinner-track border-t-brand motion-reduce:animate-none motion-reduce:border-brand'

const approvalFrame =
  'block h-[min(52vh,26.875rem)] w-full rounded-lg border border-input bg-raised max-mobile:min-h-82.5'

/**
 * The approval page and the two ways out of it. Kept presentational: the
 * connection stage owns the request, this owns the box and its rhythm.
 *
 * A provider that allows framing gets the page inside the dialog with a tab as
 * the fallback; one that does not gets the instruction to use a tab. Either way
 * the same note says that closing this window cancels the connection, because
 * that is what the person is deciding.
 */
/** What the press that opens the provider's page is called in each situation. */
function openLabel(tabOpened: boolean, canEmbed: boolean): string {
  if (tabOpened) return 'Open approval page again'
  return canEmbed ? 'Open in new tab' : 'Open approval in new tab'
}

export function ApprovalDialog({
  open,
  appName,
  providerName,
  waiting,
  canEmbed,
  approvalTabOpened,
  approvalUrl,
  error,
  onOpenChange,
  onOpenApproval,
  onCancel
}: ApprovalDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={`flex max-h-[92vh] w-full flex-col gap-3 ${canEmbed ? wide : narrow}`}
      >
        <DialogHeader>
          <DialogTitle>Approve {appName}</DialogTitle>
          <DialogDescription>
            Approve {appName} with {providerName}. Sozos will continue once
            approval is confirmed.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="note" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {waiting ? (
          <div className={waitingPanel} role="status">
            <span
              data-slot="approval-spinner"
              className={spinner}
              aria-hidden="true"
            />
            <span>
              <strong>Waiting for approval…</strong>
              <small>
                {approvalTabOpened || !canEmbed
                  ? 'Finish in the new tab. Sozos will continue when your provider responds.'
                  : 'Approve access below. Sozos will continue when your provider responds.'}
              </small>
            </span>
          </div>
        ) : (
          !canEmbed && (
            <Alert variant="instruction" role="note">
              <AlertDescription>
                This provider requires approval in a new tab. Open the approval
                page and finish there. Closing this window cancels the
                connection.
              </AlertDescription>
            </Alert>
          )
        )}
        {canEmbed && !approvalTabOpened && (
          <>
            <Alert variant="instruction" role="note">
              <AlertDescription>
                If the page is blank or needs more room, open it in a new tab.
              </AlertDescription>
            </Alert>
            <iframe
              title="Storage provider approval"
              src={approvalUrl}
              sandbox="allow-forms allow-scripts allow-same-origin allow-popups allow-top-navigation-by-user-activation"
              referrerPolicy="no-referrer"
              className={approvalFrame}
            />
          </>
        )}
        <div
          data-slot="dialog-footer"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-4.25 max-mobile:sticky max-mobile:bottom-0 max-mobile:z-2 max-mobile:bg-panel max-mobile:[&>*]:basis-45 max-mobile:[&>*]:grow"
        >
          <Button
            size="app"
            variant={canEmbed ? 'soft' : 'plain'}
            onClick={onOpenApproval}
          >
            {openLabel(approvalTabOpened, canEmbed)}
          </Button>
          <Button size="app" variant="plain" onClick={onCancel}>
            Cancel connection
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
