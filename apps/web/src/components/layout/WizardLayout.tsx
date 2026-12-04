import { Link, Navigate, Outlet } from 'react-router-dom'
import { ThemeToggle } from '@/components/layout/ThemeToggle'
import { StorageChip } from '@/components/layout/StorageChip'
import { ImportFrame } from '@/components/layout/ImportFrame'
import { useLeaveBlocked } from '@/components/layout/LeaveTransferGuard'

/** The wordmark: the s mark and the name, in one line. */
function Brand() {
  return (
    <>
      <span
        className="grid size-8 place-items-center rounded-mark bg-brand-mark text-mark leading-none tracking-mark text-brand-mark-ink"
        aria-hidden="true"
      >
        s
      </span>{' '}
      sozos
    </>
  )
}

const brand =
  'inline-flex items-center gap-2.25 text-wordmark font-mark tracking-wordmark text-ink-brand'

/**
 * The shell every wizard screen sits in: the wordmark, the theme toggle, the
 * frame that says which import this is, and the footer that says where the
 * originals stay. The screen below it swaps; none of this does.
 *
 * No toast host yet: toasts arrive with the first screen that has an action to
 * report, and a provider with nothing to say is one more thing to trust.
 */
export function WizardLayout() {
  // Leaving the status screen mid-copy is asked about first; until then no other
  // step is mounted, so nothing starts fetching or preparing behind the question.
  const blocked = useLeaveBlocked()
  return (
    <div className="mx-auto flex min-h-screen max-w-shell flex-col">
      <header className="flex items-center justify-between gap-3.5 border-b border-border px-gutter py-6.75 max-mobile:px-4.75 max-mobile:py-4">
        <Link
          className={`${brand} no-underline`}
          to="/"
          aria-label="Sozos home"
        >
          <Brand />
        </Link>
        <div className="flex items-center gap-2.5">
          <StorageChip />
          <ThemeToggle />
        </div>
      </header>
      <ImportFrame />
      <main>{blocked ? <Navigate to="/transfer" replace /> : <Outlet />}</main>
      <footer className="mt-auto flex justify-between gap-5 border-t border-border px-gutter py-5 text-caption text-ink-faint max-mobile:flex-wrap">
        <span>Sozos · Move your files into a private Sia copy</span>
        <span>Your originals stay in your old drive</span>
      </footer>
    </div>
  )
}
