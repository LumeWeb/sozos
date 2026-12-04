import { useMigration } from '@/context'
import { formatBytes } from '@/lib/utils'
import {
  accountOf,
  useDestinationAccount
} from '@/components/steps/review/use-destination-account'

/**
 * What the account holds, in the header, once there is an account to ask.
 *
 * It is the same answer the review and the status screen give, read when this
 * frame mounts: the session is already bound by then, so the figure costs one
 * question and is what the screens below it will also say. The app names itself,
 * so the header states the account a person connected rather than one this code
 * assumed.
 */
export function StorageChip() {
  const { destinationWriter } = useMigration()
  const account = accountOf(useDestinationAccount(destinationWriter))
  if (!account) return null
  const app = destinationWriter?.getAppMeta().name
  return (
    <span
      data-slot="storage-chip"
      className="rounded-full border border-border px-2.75 py-1 text-caption tabular-nums text-ink-medium"
    >
      {app ? `${app} · ` : ''}
      <b className="font-bold text-ink-strong">
        {formatBytes(account.pinnedBytes)} used
      </b>
    </span>
  )
}
