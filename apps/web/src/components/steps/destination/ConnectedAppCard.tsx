import { Button } from '@/components/ui/button'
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
