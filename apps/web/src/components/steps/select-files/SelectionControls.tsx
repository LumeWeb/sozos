import type { FileResource } from '@sozos/contracts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatBytes } from '@/lib/utils'
import { plural } from '@/lib/many'
import type { FileSelection } from './use-file-selection'

/**
 * The two places a selection is answered: the toolbar over the list, where it is
 * changed, and the bar under the list, where it is confirmed.
 *
 * They are one file because they are one question asked twice ("what have I
 * picked, and is it what I meant?"), and because the continue press must be
 * refused for exactly the reasons the toolbar is still working: a drive being
 * walked, a folder being read, or nothing picked. Splitting that rule across two
 * components would let the bar offer a review of a selection still being
 * assembled.
 */

/**
 * What the picked files add up to.
 *
 * A converted document has no length until review produces it, so the total can
 * only be exact about the files that already have one. Saying "at least" is the
 * accurate version of a sum with a hole in it.
 */
export function describeSelectionSize(files: FileResource[]): string {
  const total = files.reduce((sum, file) => sum + file.size, 0)
  const converted = files.filter((file) => file.converted).length
  if (!converted) return formatBytes(total)
  if (converted === files.length) return 'sizes confirmed at review'
  const stored = files.reduce(
    (sum, file) => sum + (file.converted ? 0 : file.size),
    0
  )
  return `at least ${formatBytes(stored)}`
}

export function BrowseToolbar({
  selection,
  itemCount,
  waiting,
  search,
  onSearch
}: {
  selection: FileSelection
  itemCount: number | undefined
  /** The first-visit walk owns the selection: nothing may fight it. */
  waiting: boolean
  search: string
  onSearch: (query: string) => void
}) {
  const {
    selectedFiles,
    busyFolderId,
    scanning,
    selectEverything,
    stopScan,
    clear
  } = selection
  return (
    <div
      data-slot="browse-toolbar"
      className="mb-3.75 flex flex-wrap items-center justify-between gap-2.5 text-body"
    >
      <b>Your files</b>
      {itemCount !== undefined && (
        <span className="text-xs leading-body text-ink-faint">
          {plural(itemCount, 'item', 'items')} here
        </span>
      )}
      {scanning ? (
        // The walk is a press somebody made and can take back: stopping leaves the
        // selection as it was, rather than committing the part that was read.
        <Button variant="soft" size="app" onClick={stopScan}>
          Stop selecting
        </Button>
      ) : (
        <Button
          variant="soft"
          size="app"
          disabled={waiting || busyFolderId !== null}
          onClick={() => void selectEverything()}
        >
          Select all files
        </Button>
      )}
      <Button
        variant="plain"
        size="app"
        disabled={!selectedFiles.length}
        onClick={clear}
      >
        Clear
      </Button>
      <Input
        className="w-full max-w-55 text-xs"
        aria-label="Search files across your drive"
        placeholder="Find a file anywhere"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
      />
    </div>
  )
}

/**
 * The continue press, and the one sentence that has to be true before it works.
 *
 * The review pause opens over the picker's list, so this bar is the last place the
 * selection is visible before a destination check starts. The count beside the
 * press is a status line for that reason.
 */
export function ContinueBar({
  selection,
  waiting,
  onReview
}: {
  selection: FileSelection
  waiting: boolean
  onReview: () => void
}) {
  const { selectedFiles, scanning, busyFolderId } = selection
  const count = selectedFiles.length
  // The same three reasons the toolbar works for: a drive walked, a folder read,
  // nothing picked.
  const assembling = waiting || scanning || busyFolderId !== null
  return (
    <div
      data-slot="continue-bar"
      className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line-strong bg-card px-4.75 py-3.75"
    >
      <div>
        <b
          className="block text-body"
          role="status"
          aria-label="Selected file count"
        >
          {assembling
            ? 'Checking your drive…'
            : `${plural(count, 'file selected', 'files selected')}`}
        </b>
        <p className="m-0 mt-1 text-caption text-ink-faint">
          {assembling
            ? 'Selection appears when the check is complete'
            : `${describeSelectionSize(selectedFiles)} · Review before copying`}
        </p>
      </div>
      <Button size="app" disabled={assembling || !count} onClick={onReview}>
        Review selected files →
      </Button>
    </div>
  )
}
