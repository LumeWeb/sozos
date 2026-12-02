import { Button } from '@/components/ui/button'
import { useMigration } from '@/context'
import { cloudRegistry } from '@/plugins'
import { driveLabel } from '@/lib/drive-names'
import { driveAction, driveActionLabel, driveHint } from './copy'
import { SourceState, type SourceConnection } from './use-source-connection'

const row =
  'flex w-full flex-wrap items-center gap-3 rounded-lg border border-line-strong bg-card px-3.5 py-3.25 text-left hover:border-accent-line'

const avatar =
  'flex-none grid size-10.5 place-items-center rounded-lg bg-panel-sunken font-heading text-display text-accent-ink'

/**
 * The drives this build can connect, one row each, in the shape the current
 * state gives them.
 *
 * A row is the same row in every state (name, what pressing it will do, and the
 * controls that state offers), so the picker is one component and each state is
 * the `state` passed in.
 *
 * Pressing a drive starts its sign-in in whichever way that drive declared: a
 * form it described, a consent it wrote, or its own window.
 */
export function SourceDriveList({
  connection,
  state
}: {
  connection: SourceConnection
  state: SourceState
}) {
  const { isResuming, migrationPlan } = useMigration()
  const {
    connectedName,
    connecting,
    readyFor,
    expiredProvider,
    busy,
    connect,
    continueSignIn,
    prepare,
    switchDrive,
    disconnect
  } = connection

  function choose(key: string) {
    if (readyFor === key) continueSignIn(key)
    else void connect(key)
  }

  const keys = cloudRegistry
    .listProviders()
    .filter(
      (key) =>
        !isResuming ||
        cloudRegistry.getPlugin(key)?.name === migrationPlan?.source.adapter
    )

  return (
    <div className="grid gap-2" aria-label="Cloud drives">
      {keys.map((key) => {
        const name = cloudRegistry.getPlugin(key)?.name
        const label = driveLabel(key)
        const connected = connectedName === name
        const expired = expiredProvider === name || expiredProvider === key
        const readyToContinue = readyFor === key
        const hint = driveHint({
          connected,
          isResuming,
          needsReconnect: expired,
          hasConnectedDrive: connectedName !== null
        })
        return (
          <div
            key={key}
            className={row}
            aria-current={connected ? 'true' : undefined}
            // Reaching for a drive prepares it, so the press that follows opens
            // its window inside the click instead of waiting for a script.
            onPointerEnter={() => prepare(key)}
            onFocus={() => prepare(key)}
          >
            <span className={avatar} aria-hidden="true">
              {label.slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1">
              <b className="mb-0.75 block truncate text-sm leading-normal">
                {label}
              </b>
              <small className="block text-xs leading-compact text-ink-faint">
                {hint}
              </small>
            </span>
            <span className="flex shrink-0 flex-wrap items-center justify-end gap-2 max-mobile:ml-auto max-mobile:justify-start">
              <Button
                variant="soft"
                size="sm"
                aria-label={driveActionLabel({
                  label,
                  connected,
                  readyToContinue,
                  hasConnectedDrive: connectedName !== null
                })}
                disabled={busy || connected}
                onClick={() => choose(key)}
              >
                {driveAction({
                  connected,
                  readyToContinue,
                  connecting: connecting === key,
                  hasConnectedDrive: connectedName !== null
                })}
              </Button>
              {connected && !isResuming && state === SourceState.Connected && (
                <>
                  <Button
                    variant="plain"
                    size="app"
                    className="min-h-11.5 gap-1.75 text-caption"
                    aria-label={`Use a different drive instead of ${label}`}
                    disabled={busy}
                    onClick={switchDrive}
                  >
                    Use a different drive
                  </Button>
                  <Button
                    variant="plain"
                    size="app"
                    className="min-h-11.5 gap-1.75"
                    aria-label={`Disconnect from ${label}`}
                    disabled={busy}
                    onClick={disconnect}
                  >
                    Disconnect
                  </Button>
                </>
              )}
            </span>
          </div>
        )
      })}
    </div>
  )
}
