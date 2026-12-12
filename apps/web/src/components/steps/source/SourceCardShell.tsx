import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useMigration } from '@/context'
import { cloudRegistry } from '@/plugins'
import { SignInKind } from '@sozos/cloud'
import { ProviderProblemNote } from './ProviderProblemNote'
import { sourceBadge, sourceLead, sourceTitle } from './copy'
import type { SourceConnection } from './use-source-connection'

const card =
  'flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-card shadow-panel'

const badge =
  'shrink-0 self-start whitespace-nowrap rounded-full border px-2.5 py-1 text-caption font-bold'

const badgeLive = `${badge} border-accent-line bg-panel-soft text-accent-ink`
const badgeIdle = `${badge} border-line-strong text-ink-faint`

const quietNote =
  'mt-4 flex items-start gap-2.5 rounded-control border border-line-soft bg-muted px-3.75 py-3.25 text-xs leading-body text-ink-medium [&_svg]:mt-px [&_svg]:shrink-0 [&_svg]:text-accent-ink'

/**
 * Whether a drive connects by picking, which is what a resume of it asks for.
 *
 * The answer is the drive's own declaration, not whether its session is kept: a
 * drive with a form keeps nothing between reloads and still has no folder to
 * pick.
 */
export function picksFor(adapter: string | null | undefined): boolean {
  if (!adapter) return false
  const plugin = cloudRegistry.getPlugin(adapter)
  if (!plugin) return false
  try {
    return (
      plugin.signIn({ origin: '', variable: () => undefined }).kind ===
      SignInKind.Pick
    )
  } catch {
    // A drive that cannot declare its sign-in cannot be asked for a folder either.
    return false
  }
}

/**
 * The drive card's frame: its title, what it is for, and the four things it says
 * in every state: an error worth reading, an offer to go back to a saved import,
 * an offer to pick one up, and a statement that no server of this app sees the
 * drive's credentials.
 *
 * The state components fill the middle. The frame around it is this component, so
 * the four of them cannot drift into four different cards.
 */
export function SourceCardShell({
  connection,
  children
}: {
  connection: SourceConnection
  children: ReactNode
}) {
  const {
    checkpointError,
    migrationError,
    hasIncompleteMigration,
    dismissIncompleteMigration,
    isResuming,
    migrationPlan
  } = useMigration()
  const { connectedName, busy, notice, problem } = connection
  const copy = {
    connectedName,
    isResuming,
    resumeAdapter: migrationPlan?.source.adapter,
    resumePicks: picksFor(migrationPlan?.source.adapter)
  }
  return (
    <section className={card} aria-labelledby="source-title">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="mb-1.5 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
            From
          </p>
          <h2
            id="source-title"
            className="m-0 font-heading text-subtitle leading-display font-normal tracking-title"
          >
            {sourceTitle(copy)}
          </h2>
        </div>
        <span className={connectedName ? badgeLive : badgeIdle}>
          {sourceBadge(connectedName)}
        </span>
      </header>
      <p className="text-xs leading-body text-ink-faint">{sourceLead(copy)}</p>
      {(checkpointError || migrationError) && (
        <Alert variant="note" role="alert">
          <AlertDescription>
            {checkpointError || migrationError}
          </AlertDescription>
        </Alert>
      )}
      {problem && <ProviderProblemNote problem={problem} />}
      {notice && (
        <Alert
          variant="note"
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          <AlertDescription>{notice.message}</AlertDescription>
        </Alert>
      )}
      {isResuming && (
        <Alert variant="note" role="note">
          <AlertDescription>
            <p>
              Not ready to connect? Your saved import will still be here when
              you return.
            </p>
            <Button
              variant="plain"
              size="app"
              disabled={busy}
              onClick={() => void connection.leave()}
            >
              Back to start
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {hasIncompleteMigration && !isResuming && (
        <Alert variant="note" role="note">
          <AlertDescription>
            <p>
              You have a saved import. Reconnect the same accounts to see which
              files still need attention.
            </p>
            <div className="mt-6 flex flex-wrap gap-2.75">
              <Button
                variant="soft"
                size="app"
                disabled={busy}
                onClick={() => void connection.resume()}
              >
                Review saved import
              </Button>
              <Button
                variant="plain"
                size="app"
                disabled={busy}
                onClick={dismissIncompleteMigration}
              >
                Hide reminder
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {children}
      <Alert variant="note" role="note">
        <AlertDescription>
          <p>
            Sozos runs in your browser. No Sozos server handles your passwords,
            encryption keys, or file contents. Your browser sends sign-in
            details straight to the drive: the service you chose, or the server
            you pointed it at.
          </p>
          <p>
            When you import, files you choose are encrypted on your device
            before they’re uploaded to Sia.
          </p>
        </AlertDescription>
      </Alert>
      {!isResuming && (
        <p className={quietNote}>
          <Info size={16} aria-hidden="true" />
          <span>
            This drive stays connected when you reload, and asks again once you
            close the tab.
          </span>
        </p>
      )}
    </section>
  )
}
