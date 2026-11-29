import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useMigration } from '@/context'
import { DestinationCard } from '@/components/steps/destination/DestinationCard'
import { SourceCard } from '@/components/steps/source/SourceCard'
import { Page, PageColumn } from '@/components/layout/Page'

/** Left to right is the copy's direction, matching the frame above. */
const columns = 'grid grid-cols-1 items-start gap-4.5 wide:grid-cols-2'

/** The one action that leaves this screen, said once so the two branches of its
 * copy cannot drift apart. */
const footer =
  'mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4.5 py-3.25 shadow-panel'

/**
 * Both connections on one surface, in the order they matter: where the files go,
 * then where they come from. Each card connects in place (its consent and its
 * approval open over this screen), so connecting something never replaces the
 * page. One action at the bottom, enabled only when both ends are live.
 */
/** What the quiet line under the two cards says about how far setup has come. */
function waitingLine(destination: boolean, source: boolean): string {
  if (!destination) return 'Connect a Sia app to continue.'
  if (!source) return 'Choose a cloud drive to continue.'
  return 'Both are connected. Nothing is copied until you review the list.'
}

export function ConnectSetup() {
  const { destinationWriter, sourceProvider, isResuming, migrationPlan } =
    useMigration()
  const navigate = useNavigate()
  const ready =
    !!destinationWriter &&
    !!sourceProvider &&
    (!isResuming || sourceProvider.name === migrationPlan?.source.adapter)
  const waiting = waitingLine(!!destinationWriter, !!sourceProvider)
  return (
    <Page aria-labelledby="setup-title">
      <PageColumn width="wide">
        <p className="mb-4 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
          Set up
        </p>
        <h1 id="setup-title" className="text-page-title leading-heading">
          Set up your import.
        </h1>
        <p className="mb-7.5 text-base leading-copy text-muted-foreground">
          Copy files from your cloud drive into your Sia app. Your originals
          stay where they are, and nothing is copied until you review the list.
        </p>
        <div className={columns}>
          <SourceCard />
          <DestinationCard />
        </div>
        <div className={footer}>
          <p className="text-xs leading-body text-ink-faint">{waiting}</p>
          <Button
            size="app"
            disabled={!ready}
            onClick={() => void navigate('/select-files')}
          >
            {isResuming ? 'Review what remains' : 'Choose files'}{' '}
            <span aria-hidden="true">→</span>
          </Button>
        </div>
      </PageColumn>
    </Page>
  )
}
