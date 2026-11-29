import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ApprovalDialog } from './ApprovalDialog'
import { ConnectedAppCard } from './ConnectedAppCard'
import { DestinationChoices } from './DestinationChoices'
import { FinishStep } from './FinishStep'
import { RecoveryStep } from './RecoveryStep'
import { useDestinationConnection } from './use-destination-connection'
import { DestinationStage } from './destination-state'

const card =
  'flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-card shadow-panel'

const badge =
  'shrink-0 self-start whitespace-nowrap rounded-full border px-2.5 py-1 text-caption font-bold'
const badgeLive = `${badge} border-accent-line bg-panel-soft text-accent-ink`
const badgeIdle = `${badge} border-line-strong text-ink-faint`

const failedActions = 'mt-6 flex flex-wrap gap-2.75'
const status = 'text-xs leading-body text-ink-faint'

/**
 * The Sia half of the setup screen: choose an app and its storage account, prove
 * the account is yours, and confirm.
 *
 * The flow is in `useDestinationConnection`, the two choices in
 * `DestinationChoices`, and each later stage in its own file. What stays here is
 * the card's frame and the stage switch, so no file holds more than one reason to
 * change: a stage's copy, the choice markup, or the order of the flow.
 */
export function DestinationCard() {
  const connection = useDestinationConnection()
  const {
    stage,
    error,
    approvalOpen,
    approvalUrl,
    approvalTabOpened,
    canEmbed,
    selected,
    providerLabel,
    isResuming,
    destinationWriter,
    openApproval,
    cancelConnection
  } = connection
  return (
    <section className={card} aria-labelledby="destination-title">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="mb-1.5 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
            To
          </p>
          <h2
            id="destination-title"
            className="m-0 font-heading text-subtitle leading-display font-normal tracking-title"
          >
            Choose a Sia app.
          </h2>
        </div>
        <span className={destinationWriter ? badgeLive : badgeIdle}>
          {destinationWriter ? 'Connected' : 'Not connected'}
        </span>
      </header>
      <p className="text-xs leading-body text-ink-faint">
        This is where your copied files will go. The key that lets this tab read
        and write your Sia app is never written to this device, so reloading
        asks for it again. Nothing you have already reviewed is lost.
      </p>
      {isResuming && (
        <Alert variant="note" role="note">
          <AlertDescription>
            Reconnect the same app and existing account used for your saved
            import. Creating new access cannot resume it.
          </AlertDescription>
        </Alert>
      )}
      {error && !approvalOpen && (
        <Alert variant="note" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!destinationWriter &&
        (stage === DestinationStage.Select ||
          stage === DestinationStage.Phrase) && (
          <DestinationChoices connection={connection} />
        )}
      {stage === DestinationStage.Phrase && (
        <RecoveryStep connection={connection} />
      )}
      {stage === DestinationStage.Finish && (
        <FinishStep connection={connection} />
      )}
      {(stage === DestinationStage.Complete || destinationWriter) && (
        <ConnectedAppCard connection={connection} />
      )}
      {stage === DestinationStage.Failed && (
        <div className={failedActions}>
          <Button
            variant="plain"
            size="app"
            onClick={() => void cancelConnection()}
          >
            Close connection and start again
          </Button>
        </div>
      )}
      {(stage === DestinationStage.Connecting ||
        stage === DestinationStage.Closing) && (
        <p role="status" className={status}>
          {stage === DestinationStage.Closing
            ? 'Closing connection…'
            : 'Connecting…'}
        </p>
      )}
      <ApprovalDialog
        open={approvalOpen}
        appName={selected?.app.name ?? ''}
        providerName={providerLabel}
        waiting={stage === DestinationStage.Waiting}
        canEmbed={canEmbed}
        approvalTabOpened={approvalTabOpened}
        approvalUrl={approvalUrl}
        error={error}
        onOpenChange={(open) => {
          if (!open && approvalOpen) void cancelConnection()
        }}
        onOpenApproval={openApproval}
        onCancel={() => void cancelConnection()}
      />
    </section>
  )
}
