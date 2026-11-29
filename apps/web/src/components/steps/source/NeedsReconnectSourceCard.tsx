import { SourceCardShell } from './SourceCardShell'
import { SourceState } from './use-source-connection'
import { SourceDriveList } from './SourceDriveList'
import type { SourceConnection } from './use-source-connection'

/**
 * A sign-in this tab had stored has lapsed, and the provider could not renew it
 * without a window somebody had to open.
 *
 * The state sits between the two the card knows: nothing the person did ended the
 * session, and the token no longer works. It says what happened and offers the one
 * action that fixes it, which is a click.
 */
export function NeedsReconnectSourceCard({
  connection
}: {
  connection: SourceConnection
}) {
  return (
    <SourceCardShell connection={connection}>
      <SourceDriveList
        connection={connection}
        state={SourceState.NeedsReconnect}
      />
    </SourceCardShell>
  )
}
