import { SourceCardShell } from './SourceCardShell'
import { SourceState } from './use-source-connection'
import { SourceDriveList } from './SourceDriveList'
import type { SourceConnection } from './use-source-connection'

/**
 * Nothing is connected yet: the picker, every drive offered, and nothing else.
 *
 * The line that this tab talks to the drive directly sits in the shell, because it
 * is true in every state; here there is only the choice itself.
 */
export function DisconnectedSourceCard({
  connection
}: {
  connection: SourceConnection
}) {
  return (
    <SourceCardShell connection={connection}>
      <SourceDriveList
        connection={connection}
        state={SourceState.Disconnected}
      />
    </SourceCardShell>
  )
}
