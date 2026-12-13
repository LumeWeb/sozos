import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useNavigate } from 'react-router-dom'
import { RefreshCwIcon } from 'lucide-react'
import { Page } from '@/components/layout/Page'
import { useMigration } from '@/context'
import { cn } from '@/lib/utils'
import { ReviewDialog } from '../review/ReviewDialog'
import { BrowseToolbar, ContinueBar } from './SelectionControls'
import { PickerBody } from './PickerBody'
import { PickerHeading } from './PickerHeading'
import { pickerView } from './picker-view'
import { ROOT, useFolderListing } from './use-folder-listing'
import { useFileSearch } from './use-file-search'
import { SelectionTone, useFileSelection } from './use-file-selection'

/**
 * The picker: a drive, and a review that opens over it.
 *
 * This file is the screen: the heading, the order the reads happen in, and what
 * is said while nothing can be read yet. What was read belongs to
 * `use-folder-listing`, what is picked to `use-file-selection`, which of the
 * eight bodies to show to `picker-view` and the rows to `PickerBody`, the two
 * bars to `SelectionControls`, and the pause itself to the review. That leaves
 * one decision here: when to read, and when to stop reading because someone is
 * already looking at a review of what was read.
 */

export function SelectFiles({
  reviewOnMount = false
}: {
  /** `/review` is the same picker with its pause already open. */
  reviewOnMount?: boolean
} = {}) {
  const { sourceProvider, isResuming } = useMigration()
  const navigate = useNavigate()
  const selection = useFileSelection()
  const listing = useFolderListing(sourceProvider, !isResuming)
  const [search, setSearch] = useState('')
  const searchResult = useFileSearch(sourceProvider, search)
  const [reviewRequested, setReviewRequested] = useState(reviewOnMount)
  const walked = useRef(false)
  const rootItems = listing.items.get(ROOT.id)

  // A saved import has nothing to browse and nothing to pick: reviewing what
  // remains is the only read it deserves, so the pause is open for as long as the
  // screen is.
  const reviewOpen = isResuming || reviewRequested

  // The first visit starts with everything importable already picked: the
  // screen's question is what to leave out, and an empty list would ask it
  // backwards. One walk, stated while it runs, and open to being overruled the
  // moment someone touches a box.
  useEffect(() => {
    if (!sourceProvider || !rootItems || walked.current || isResuming) return
    if (selection.selectedFiles.length) return
    walked.current = true
    void selection.selectEverything(rootItems)
  }, [isResuming, rootItems, selection, sourceProvider])

  // A saved import has nothing to browse: the review of what remains is the
  // whole screen. Returning to the picker would invite a fresh selection over a
  // plan, so closing the review leaves for the connection it came from.
  if (isResuming)
    return (
      <Page aria-labelledby="picker-title">
        <PickerHeading
          kicker="Saved import"
          title="Review what remains."
          lead="This import is saved in this browser. Check the remaining files, then continue where it stopped."
        />
        {reviewOpen && (
          <ReviewDialog
            open
            onOpenChange={(open) => {
              setReviewRequested(open)
              if (!open) void navigate('/connect')
            }}
          />
        )}
      </Page>
    )

  const query = search.trim()
  const waiting =
    selection.scanning ||
    (!!sourceProvider &&
      !selection.selectedFiles.length &&
      !rootItems &&
      !listing.rootError &&
      selection.notice?.tone !== SelectionTone.Error)
  return (
    <Page aria-labelledby="picker-title">
      <PickerHeading
        kicker="Files from your cloud drive"
        title="Choose files."
        lead="Importable files are selected for review. Change your selection before copying."
      />
      {waiting && (
        <div
          data-slot="selection-walk"
          role="status"
          aria-label="Selecting files for review"
          className="my-4 flex items-start gap-3 rounded-control border border-line-soft bg-panel-soft p-4.5 text-ink-strong"
        >
          <RefreshCwIcon
            data-slot="scan-spinner"
            className="mt-0.5 size-5 shrink-0 animate-scan-rotate motion-reduce:animate-none"
            aria-hidden="true"
          />
          <div>
            <strong className="block text-sm leading-label">
              Finding files to review…
            </strong>
            <p className="mt-1.25 text-xs leading-normal text-ink-medium">
              {selection.scannedCount
                ? `${selection.scannedCount} items checked so far.`
                : 'Reading your drive. This may take a moment.'}
            </p>
            <p className="mt-1.25 text-xs leading-normal text-ink-medium">
              Your selection will appear when this finishes. Nothing is being
              copied.
            </p>
            {selection.scanning && <StopWalk onStop={selection.stopScan} />}
          </div>
        </div>
      )}
      {selection.busyFolderId !== null && !waiting && (
        // A folder walk disables the same controls as a whole-drive walk without
        // taking the list away, so its way out sits beside the list rather than in
        // a card that is only there while a whole drive is read.
        <div
          data-slot="folder-walk"
          className="my-4 flex items-center justify-between gap-3 rounded-control border border-line-soft bg-panel-soft px-4.5 py-3 text-ink-strong"
        >
          <span className="text-xs leading-body text-ink-medium">
            Reading this folder. Nothing is being copied.
          </span>
          <StopWalk onStop={selection.stopScan} />
        </div>
      )}
      <div
        data-slot="picker"
        // While the walk reads the drive, the list reports and takes no clicks: it
        // scrolls nowhere and says so by fading.
        // The card beside it says the same thing in words; this is the half a
        // person notices before they try the thing that would not work.
        className={cn(
          'min-h-85 rounded-xl border border-line-soft bg-card shadow-panel',
          waiting && 'pointer-events-none opacity-45'
        )}
        aria-busy={waiting}
      >
        <div className="p-file-main">
          <BrowseToolbar
            selection={selection}
            itemCount={rootItems?.length}
            waiting={waiting}
            search={search}
            onSearch={setSearch}
          />
          <SkippedEntries
            listing={listing.skipped}
            selection={selection.skipped ?? []}
          />
          {selection.notice && (
            <p
              role={
                selection.notice.tone === SelectionTone.Error
                  ? 'alert'
                  : 'status'
              }
              className="text-xs leading-body text-ink-faint"
            >
              {selection.notice.message}
            </p>
          )}
          <PickerBody
            view={pickerView({
              query,
              search: searchResult,
              rootError: listing.rootError,
              root: rootItems
            })}
            selection={selection}
            listing={listing}
          />
          <p className="text-xs leading-body text-ink-faint">
            Online documents such as Google Docs are converted to an editable
            file when you copy them. Empty files cannot be imported.
          </p>
        </div>
      </div>
      <ContinueBar
        selection={selection}
        waiting={waiting}
        onReview={() => setReviewRequested(true)}
      />
      {/* Mounted only when asked for: the review runs a destination check, so it
          must not start while someone is still picking files. */}
      {reviewOpen && <ReviewDialog open onOpenChange={setReviewRequested} />}
    </Page>
  )
}

/**
 * What the drives listed and this app could not carry, said once and in their words.
 *
 * An entry with a name a destination path cannot hold, or a document Google will not
 * export, is not a reason to hide the rest of a folder: it is a reason to say which
 * entry is missing and what to do about it. The advice is the same either way —
 * rename it in the drive, or leave it behind and copy the rest.
 */
function SkippedEntries({
  listing,
  selection
}: {
  listing: string[]
  selection: string[]
}) {
  const messages = [...new Set([...listing, ...selection])]
  if (!messages.length) return null
  return (
    <div
      data-slot="skipped"
      role="status"
      className="mt-3 rounded-control border border-line-soft bg-panel-soft p-3 text-xs leading-body text-ink-medium"
    >
      <strong className="block text-ink-strong">
        {messages.length === 1
          ? '1 item was left out.'
          : `${messages.length} items were left out.`}
      </strong>
      <ul className="mt-1.5 list-disc space-y-1 pl-4">
        {messages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
      <p className="mt-1.5">
        Rename it in your drive and reload this page to include it, or copy the
        rest without it.
      </p>
    </div>
  )
}

/** The press that ends a walk, said the same wherever a walk is reported. */
function StopWalk({ onStop }: { onStop: () => void }) {
  return (
    <Button variant="soft" size="sm" data-slot="stop-scan" onClick={onStop}>
      Stop selecting
    </Button>
  )
}
