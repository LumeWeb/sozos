import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/utils'
import {
  accountOf,
  useDestinationAccount
} from '@/components/steps/review/use-destination-account'
import type { DestinationConnection } from './use-destination-connection'

const panel = 'mt-5 rounded-xl border border-border bg-card p-pad shadow-panel'
const eyebrow =
  'text-state font-extrabold tracking-label text-ink-faint uppercase'
const title = 'mt-1.5 mb-2.25 font-sans text-title font-bold tracking-title'
const hint = 'text-xs leading-body text-ink-faint'
const actions = 'mt-6 flex flex-wrap gap-2.75'

/**
 * A Sia app is connected. It says which one, so the choice is checkable rather
 * than remembered, and offers the one thing left to do about it: choose another.
 *
 * Offering a second account here would suggest both are in use at once; only one
 * is, and the way to change it is to replace it.
 */
export function ConnectedAppCard({
  connection
}: {
  connection: DestinationConnection
}) {
  const { destinationWriter, selected, cancelConnection } = connection
  // The first frame where the figures exist, and the one where a person can still
  // act on them: 0.4 GB free is worth knowing before picking a thousand files.
  const account = accountOf(useDestinationAccount(destinationWriter))
  return (
    <div className={panel}>
      <p className={eyebrow}>App connected</p>
      <h3 className={title}>
        {destinationWriter?.getAppMeta().name ?? selected?.app.name} is ready.
      </h3>
      <p className={hint}>
        This is where your files will go. Choose the drive they come from,
        above.
      </p>
      {account && (
        <p
          data-slot="destination-space"
          className="mt-2 text-sm tabular-nums text-ink-medium"
        >
          <b className="font-bold text-ink-strong">
            {formatBytes(account.pinnedBytes)} used
          </b>{' '}
          of {formatBytes(account.limitBytes)}
        </p>
      )}
      <div className={actions}>
        <Button
          variant="plain"
          size="app"
          onClick={() => void cancelConnection()}
        >
          Choose another app
        </Button>
      </div>
    </div>
  )
}
