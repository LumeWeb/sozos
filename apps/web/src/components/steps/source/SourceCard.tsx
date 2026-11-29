import { ConnectedSourceCard } from './ConnectedSourceCard'
import { ConnectingSourceCard } from './ConnectingSourceCard'
import { DisconnectedSourceCard } from './DisconnectedSourceCard'
import { NeedsReconnectSourceCard } from './NeedsReconnectSourceCard'
import { SignInDialogs } from './SignInDialogs'
import { SourceState, useSourceConnection } from './use-source-connection'

/** Which card answers each state; the state is the only thing that chooses. */
const CARD = {
  [SourceState.Connected]: ConnectedSourceCard,
  [SourceState.Connecting]: ConnectingSourceCard,
  [SourceState.NeedsReconnect]: NeedsReconnectSourceCard,
  [SourceState.Disconnected]: DisconnectedSourceCard
} as const satisfies Record<SourceState, unknown>

/**
 * The drive half of the setup screen: one card, four states.
 *
 * The session is held in `useSourceConnection`, the frame in `SourceCardShell`, the
 * picker in `SourceDriveList`, and each state in its own file. What is left here is
 * the choice of state and the dialogs a sign-in opens over it; the four states and
 * their dialogs in one file would put it past four hundred lines.
 */
export function SourceCard() {
  const connection = useSourceConnection()
  const Card = CARD[connection.state]
  return (
    <>
      <Card connection={connection} />
      <SignInDialogs connection={connection} />
    </>
  )
}
