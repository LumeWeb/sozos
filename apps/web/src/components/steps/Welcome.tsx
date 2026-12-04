import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button, buttonVariants } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import { Page } from '@/components/layout/Page'
import { messageOf } from '@sozos/contracts'
import { useMigration } from '@/context'
import { drivesIntro } from '@/lib/drive-names'

/** The two-column welcome screen: the offer on the left, the drawing on the right,
 * and the same 1020px measure the rest of the page uses. */
const introLayout =
  'mx-auto grid w-full max-w-wide grid-cols-1 items-center gap-intro mobile:min-h-105 mobile:grid-cols-[minmax(0,1.1fr)_minmax(17.5rem,.8fr)]'

// Mobile first: the reference rules at ≤700px are `margin-top:34px; gap:16px`,
// and the wider figures are what a two-column layout needs.
const learn =
  'mx-auto mt-8.5 grid w-full max-w-wide grid-cols-1 gap-4 border-t border-border pt-7.25 mobile:mt-7.5 mobile:grid-cols-2 mobile:gap-learn'

const learnHeading = 'mb-2.25 text-title-lg font-bold tracking-title'
const learnCopy = 'mb-2.25 text-body leading-prose text-ink-muted'

/**
 * The welcome screen. It says what the move is, that the originals do not move, and,
 * when this browser holds one, that a saved import is still here. The saved import
 * is offered, and a press opens it.
 */
/** A resume press: whether it is running, and what it answered. */
interface ResumePress {
  running: boolean
  answer: string
}

const IDLE_RESUME: ResumePress = { running: false, answer: '' }

export function Welcome() {
  const {
    hasIncompleteMigration,
    hasSavedImports,
    beginResume,
    checkpointError
  } = useMigration()
  const navigate = useNavigate()
  // A resume claims the saved import and then changes the URL, in that order and
  // in one tick; `useActionState` would deliver the claim in a transition, after
  // the route guard had already looked. One value carries the press: whether it
  // is running, and the sentence it answered with.
  const [resumePress, setResumePress] = useState<ResumePress>(IDLE_RESUME)
  const error = resumePress.answer
  const restoring = resumePress.running

  async function resume() {
    if (restoring) return
    setResumePress({ running: true, answer: '' })
    try {
      await beginResume()
      void navigate('/connect')
    } catch (cause) {
      setResumePress({
        running: false,
        answer: messageOf(cause, 'Could not open saved import')
      })
      return
    }
    setResumePress(IDLE_RESUME)
  }

  return (
    <Page aria-labelledby="welcome-title">
      <div className={introLayout}>
        <div>
          <p className="mb-4 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
            Private file migration
          </p>
          <h1 id="welcome-title">Copy files from your cloud drive to Sia.</h1>
          <p className="mb-7.5 max-w-narrow text-base leading-copy text-muted-foreground">
            {drivesIntro()} Your Sia app encrypts each new copy on your device
            before storing it. The originals stay in your drive.
          </p>
          <Button size="app" onClick={() => navigate('/connect')}>
            Set up your import <span aria-hidden="true">→</span>
          </Button>
          <p className="mt-4.25 text-xs leading-body text-ink-faint">
            You’ll review the files before any copying starts.
          </p>
          {hasSavedImports && (
            <section
              className="mt-5.75 rounded-lg border border-l-4 border-accent-line-soft border-l-accent-line bg-panel-soft px-5 py-4.5"
              aria-labelledby="saved-import-entry-title"
            >
              <h2 id="saved-import-entry-title">Saved imports</h2>
              <p className="mt-2 mb-4 text-sm leading-body text-ink-medium">
                {hasIncompleteMigration
                  ? 'An import is saved in this browser. Continue it or review all your saved imports. Nothing copies until you confirm.'
                  : 'See the imports this browser is still holding on to.'}
              </p>
              <div className="flex flex-wrap gap-2.25">
                <Link
                  className={buttonVariants({ variant: 'soft', size: 'app' })}
                  to="/saved-imports"
                >
                  View saved imports <span aria-hidden="true">→</span>
                </Link>
                {hasIncompleteMigration && (
                  <Button
                    variant="plain"
                    size="app"
                    disabled={restoring}
                    onClick={() => void resume()}
                  >
                    Continue saved import
                  </Button>
                )}
              </div>
            </section>
          )}
          {(checkpointError || error) && (
            <Alert variant="note">
              <AlertDescription>{checkpointError || error}</AlertDescription>
            </Alert>
          )}
        </div>
        <div className="illustration" aria-hidden="true">
          <div className="folder" />
        </div>
      </div>
      <div className={learn} aria-label="What Sozos and Sia do">
        <div>
          <h2 className={learnHeading}>What Sozos does</h2>
          <p className={learnCopy}>
            Choose the files you want, review them, and follow each result. You
            don’t have to download everything and upload it again yourself.
          </p>
        </div>
        <div>
          <h2 className={learnHeading}>What Sia does</h2>
          <p className={learnCopy}>
            Your app encrypts files on your device before Sia stores them across
            separate hosts. No host receives a readable copy. Your files in the
            old drive are unchanged.
          </p>
        </div>
        <details className="col-span-full border-t border-border pt-5">
          <summary
            className={`w-fit cursor-pointer text-body font-bold text-accent-ink ${FOCUS_RING_CLASS}`}
          >
            How does the move work?
          </summary>
          <ol className="my-4 pl-5.5 text-body leading-prose text-ink-muted [&>li+li]:mt-2">
            <li>Connect a Sia app and the drive that holds your files.</li>
            <li>Choose files and check the list before you start.</li>
            <li>
              See which copies the app confirms. If a result is unclear, Sozos
              won’t automatically copy that file again.
            </li>
          </ol>
          <a
            className="text-xs font-bold text-accent-ink underline-offset-3"
            href="https://sia.tech/learn"
            target="_blank"
            rel="noopener noreferrer"
          >
            Read Sia’s technical guide
          </a>
        </details>
      </div>
    </Page>
  )
}
