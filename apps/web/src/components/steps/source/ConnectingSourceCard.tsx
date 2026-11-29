import { Alert, AlertDescription } from '@/components/ui/alert'
import { SourceState } from './use-source-connection'
import { Button } from '@/components/ui/button'
import { driveLabel } from '@/lib/drive-names'
import { SourceCardShell } from './SourceCardShell'
import { SourceDriveList } from './SourceDriveList'
import type { SourceConnection } from './use-source-connection'

/**
 * A sign-in window is open. The picker stays where it was, disabled, because
 * choosing a drive and then losing the choice is worse than waiting; the way out
 * is one button, and it works even when the provider never answers.
 */
export function ConnectingSourceCard({
  connection
}: {
  connection: SourceConnection
}) {
  const { connecting, signIn, cancelSignIn } = connection
  return (
    <SourceCardShell connection={connection}>
      <SourceDriveList connection={connection} state={SourceState.Connecting} />
      {connecting && signIn === null && (
        <Alert variant="note" role="note">
          <AlertDescription>
            <p>
              Waiting for {driveLabel(connecting)} to finish signing in. If that
              window was closed, cancel here and choose a drive again.
            </p>
            <Button variant="soft" size="app" onClick={cancelSignIn}>
              Cancel sign-in
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </SourceCardShell>
  )
}
