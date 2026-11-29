import { Button } from '@/components/ui/button'
import { plural } from '@/lib/many'
import { FileList, FileRow } from './FileList'
import { ROOT, type FolderListing } from './use-folder-listing'
import type { FileSelection } from './use-file-selection'
import { PickerState, type PickerView } from './picker-view'

/**
 * The eight bodies the picker can show, one per case.
 *
 * Each body states one case: what the drive holds, what it refused, or what a
 * search found. The match list is drawn row by row: a searched file arrives
 * without its folder, no folder can be opened, and a tree would show one line.
 */
export function PickerBody({
  view,
  selection,
  listing
}: {
  view: PickerView
  selection: FileSelection
  listing: FolderListing
}) {
  switch (view.state) {
    case PickerState.Searching:
      return (
        <p role="status" className="text-xs text-ink-faint">
          Searching files across your drive…
        </p>
      )
    case PickerState.SearchFailed:
      return (
        <p role="alert" className="text-xs text-ink-faint">
          Search could not finish: {view.error}. Results are not complete.
        </p>
      )
    case PickerState.NoMatches:
      return (
        <p className="text-xs text-ink-faint">
          No importable files found for this name.
        </p>
      )
    case PickerState.Matches:
      return (
        <div role="group" aria-label="Search results">
          <p role="status" className="text-xs text-ink-faint">
            {plural(view.files.length, 'importable file', 'importable files')}{' '}
            found across this drive
          </p>
          {view.files.map((file) => (
            <div key={file.id}>
              <FileRow
                file={file}
                depth={0}
                selected={selection.selectedPaths.has(file.path)}
                busy={selection.busyFolderId !== null}
                selection={selection}
              />
              <p data-slot="search-location" className="text-xs text-ink-faint">
                Location: {file.path}
              </p>
            </div>
          ))}
        </div>
      )
    case PickerState.RootFailed:
      return (
        <div>
          <p role="alert">Couldn’t load your files.</p>
          <Button
            variant="soft"
            size="app"
            onClick={() => void listing.expand(ROOT)}
          >
            Try again
          </Button>
        </div>
      )
    case PickerState.Loading:
      return (
        <p role="status" className="text-xs text-ink-faint">
          Loading your files…
        </p>
      )
    case PickerState.NothingHere:
      return (
        <p className="text-xs text-ink-faint">
          No files or folders found in this drive.
        </p>
      )
    case PickerState.Listing:
      return (
        <FileList
          items={listing.items}
          rootId={ROOT.id}
          expandedIds={listing.expandedIds}
          loadingIds={listing.loadingIds}
          selection={selection}
          onExpand={(folder) => void listing.expand(folder)}
        />
      )
  }
}
