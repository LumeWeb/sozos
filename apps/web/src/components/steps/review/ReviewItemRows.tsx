import { useState } from 'react'
import type { ByteTransferPlan, FileResource } from '@sozos/contracts'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/utils'
import { many } from '@/lib/many'
import { reviewRows } from './review-rows'

/** Above this many rows the list scrolls, so it says that it does. */
const SCROLLING_ROWS = 8

export function ReviewItemRows({
  plan,
  files
}: {
  plan: ByteTransferPlan | null
  files: readonly FileResource[]
}) {
  const [page, setPage] = useState(0)
  const {
    groups,
    page: visiblePage,
    pageCount,
    shown
  } = reviewRows(files, plan, page)

  return (
    <section data-slot="review-items" aria-label="Selected files">
      <h2 className="m-0 font-sans text-title font-bold tracking-title">
        Selected files ({files.length})
      </h2>
      {shown > SCROLLING_ROWS && (
        <p className="mt-2 text-xs leading-body text-ink-faint">
          Scroll the list to check all {shown} files on this page.
        </p>
      )}
      <div
        className="mt-2.5 max-h-90 overflow-y-auto rounded-control border border-line-soft"
        role="region"
        aria-label="Selected files on this page"
        tabIndex={shown > SCROLLING_ROWS ? 0 : undefined}
      >
        {shown === 0 ? (
          <p className="p-3.5 text-xs leading-body text-ink-faint">
            No files selected yet.
          </p>
        ) : (
          groups.map(({ directory, rows }) => (
            <section
              key={directory}
              data-slot="review-group"
              className="border-t border-line-soft first:border-t-0"
              aria-label={`Files in ${directory}`}
            >
              <h3 className="m-0 bg-panel-soft px-3.5 py-2.5 text-xs leading-compact font-bold break-all text-accent-ink">
                {directory === '/' ? 'Drive root' : directory}
              </h3>
              <ul className="m-0 list-none px-3.5 text-xs leading-compact break-all">
                {rows.map(({ file, name, state, described }) => (
                  <li
                    key={file.id}
                    data-slot="review-item"
                    aria-label={file.path}
                    className="border-t border-line-soft py-2.5 pr-2 first:border-t-0"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 font-semibold">{name}</span>
                      {file.converted && (
                        <span
                          data-slot="review-converted"
                          className="shrink-0 text-xs text-muted-foreground"
                        >
                          from {file.converted.label}
                        </span>
                      )}
                      <span className="shrink-0 text-xs whitespace-nowrap text-ink-faint">
                        {formatBytes(file.size)}
                      </span>
                    </div>
                    {state && (
                      <span
                        data-slot="review-state"
                        className="block text-xs leading-body text-ink-faint"
                      >
                        {state}
                      </span>
                    )}
                    {described && (
                      <p
                        data-slot="review-type"
                        className={
                          described.needsAttention
                            ? 'm-0 mt-1.25 text-xs leading-normal text-warn-ink-soft'
                            : 'm-0 mt-1.25 text-xs leading-normal text-ink-faint'
                        }
                      >
                        {described.text}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      {pageCount > 1 && (
        <div
          className="mt-6 flex flex-wrap gap-2.75"
          aria-label="Selected file pages"
        >
          <Button
            variant="soft"
            size="app"
            disabled={visiblePage === 0}
            onClick={() => setPage(visiblePage - 1)}
          >
            Previous files
          </Button>
          <span className="self-center text-xs leading-body text-ink-faint">
            Page {visiblePage + 1} of {pageCount} ·{' '}
            {many(files.length, 'selected file')}
          </span>
          <Button
            variant="soft"
            size="app"
            disabled={visiblePage === pageCount - 1}
            onClick={() => setPage(visiblePage + 1)}
          >
            Next files
          </Button>
        </div>
      )}
    </section>
  )
}
