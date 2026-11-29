import { SourceCardShell } from './SourceCardShell'
import { SourceState } from './use-source-connection'
import { SourceDriveList } from './SourceDriveList'
import type { SourceConnection } from './use-source-connection'

/**
 * A drive is connected. It stays visible as connected: a settled state that
 * hides itself reads as a state that was lost. Both ways out are offered, so
 * switching and disconnecting are named choices.
 *
 * While resuming, the picker is pinned to the saved import's own drive, so a
 * different account cannot be swapped in under a review that was already written.
 */
export function ConnectedSourceCard({
  connection
}: {
  connection: SourceConnection
}) {
  return (
    <SourceCardShell connection={connection}>
      <SourceDriveList connection={connection} state={SourceState.Connected} />
    </SourceCardShell>
  )
}
