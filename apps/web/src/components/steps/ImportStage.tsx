import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import { Page, PageColumn } from '@/components/layout/Page'

/**
 * The page one import is shown on.
 *
 * Choosing and copying share one page, one heading and one fade-in, so starting
 * the copy keeps the frame above, which says from where and to where. This says
 * what is happening to the files, and only the region under it changes when the
 * job starts.
 *
 * The way back is an anchor, because it navigates: a middle click and a copied
 * address have to keep working on it.
 */
export function ImportStage({
  kicker,
  title,
  lead,
  back,
  width = 'wide',
  region,
  children
}: {
  kicker: string
  title: string
  lead?: ReactNode | undefined
  back?: { label: string; to: string } | undefined
  width?: 'narrow' | 'medium' | 'wide'
  /** Changes only when the job underneath changes, such as choosing to copying. */
  region?: string
  children: ReactNode
}) {
  return (
    <Page aria-labelledby="import-title">
      <PageColumn width={width}>
        {back && (
          <Link
            className={`mb-9 block text-xs leading-normal font-bold text-accent-ink no-underline hover:underline ${FOCUS_RING_CLASS}`}
            to={back.to}
          >
            {back.label}
          </Link>
        )}
        <p className="mb-4 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
          {kicker}
        </p>
        <h1 id="import-title" className="text-page-title leading-heading">
          {title}
        </h1>
        {lead && (
          <p className="mb-7.5 text-base leading-copy text-muted-foreground">
            {lead}
          </p>
        )}
        {/* Keyed so a real change of job cross-fades; the heading above it is the
            part that stays, because it is the same import either way. */}
        <div
          data-slot="region-swap"
          className="animate-region-swap motion-reduce:animate-none"
          key={region}
        >
          {children}
        </div>
      </PageColumn>
    </Page>
  )
}
