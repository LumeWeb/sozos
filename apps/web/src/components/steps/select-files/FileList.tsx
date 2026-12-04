import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  FolderIcon
} from 'lucide-react'
import { isFolder } from '@sozos/contracts'
import type {
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import type { CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { canSelectFile } from '@/lib/selectable-files'
import { FolderSelection } from './folder-state'
import { formatBytes } from '@/lib/utils'
import type { FileSelection } from './use-file-selection'

/**
 * The list of what the source holds.
 *
 * A row states one of three things and offers the one control that changes it:
 * a folder can be open or closed and can carry the files under it, a file can
 * be picked or not, and a file the import cannot carry says why. The box on a
 * folder is a summary of the rows it contains, so it is drawn from the selection
 * and never remembered here.
 *
 * Nothing about picking is decided in this file: a row reports what it was asked for
 * and `use-file-selection` decides. That is what keeps a folder press, a single
 * press and "select all" agreeing about the same files.
 */

/** The mark on a folder row: it turns while the folder loads, else points its state. */
function FolderCaret({
  loading,
  expanded
}: {
  loading: boolean
  expanded: boolean
}) {
  if (loading)
    return (
      <span
        data-slot="row-spinner"
        className="size-3 animate-spin rounded-full border-2 border-primary border-t-transparent"
        aria-hidden="true"
      />
    )
  if (expanded) return <ChevronDownIcon aria-hidden="true" />
  return <ChevronRightIcon aria-hidden="true" />
}

/**
 * One level of nesting moves a row this far, from a first row that sits clear of
 * the tree's edge by the base inset. The two numbers are the shape of the tree
 * and are named where the row is drawn.
 */
const INDENT_BASE_PX = 8
const INDENT_STEP_PX = 20

const ROW_CLASS =
  'flex flex-wrap items-center gap-2 border-t border-line-soft py-3.5 pr-2 pl-[var(--row-indent)] text-xs'

/**
 * A row's inset, from the depth it is drawn at.
 *
 * The value travels as a named variable the row's class reads, so the drawing stays
 * a theme concern rather than a number handed to the DOM inline. The style itself
 * stays an object at the call site, because that is the shape a reader — and the
 * lint rule — can see.
 */
function indentOf(depth: number): string {
  return `${depth * INDENT_STEP_PX + INDENT_BASE_PX}px`
}

export interface FileListProps {
  items: Map<string, ResourceEntry[]>
  rootId: string
  expandedIds: Set<string>
  loadingIds: Set<string>
  selection: FileSelection
  onExpand: (folder: FolderResource) => void
}

export function FileList({
  items,
  rootId,
  expandedIds,
  loadingIds,
  selection,
  onExpand
}: FileListProps) {
  const { folderState, selectedPaths, busyFolderId, scanning } = selection
  // A whole-drive walk rewrites the selection when it finishes, so a row pressed
  // during it would be undone without saying so.
  const busy = busyFolderId !== null || scanning

  function renderFolder(
    folderId: string,
    depth: number,
    drawn: ReadonlySet<string>
  ): React.ReactNode {
    const children = items.get(folderId)
    // A drive that answers one folder from another draws each folder once: the
    // listing admits a loop, and following it again would never stop.
    if (!children || drawn.has(folderId)) return null
    const inside = new Set(drawn).add(folderId)
    return children.map((item) => {
      // A folder already drawn above is the same folder, not a second one.
      if (isFolder(item) && inside.has(item.id)) return null
      return (
        <div key={item.id}>
          {isFolder(item) ? (
            <FolderRow
              folder={item}
              depth={depth}
              state={folderState(item)}
              busy={busy}
              selection={selection}
              expanded={expandedIds.has(item.id)}
              loading={loadingIds.has(item.id)}
              onExpand={onExpand}
            />
          ) : (
            <FileRow
              file={item}
              depth={depth}
              selected={selectedPaths.has(item.path)}
              busy={busy}
              selection={selection}
            />
          )}
          {isFolder(item) && expandedIds.has(item.id) && (
            <div>{renderFolder(item.id, depth + 1, inside)}</div>
          )}
        </div>
      )
    })
  }

  return (
    <div
      data-slot="file-tree"
      className="max-h-110 overflow-y-auto"
      role="group"
      aria-label="Files in your drive"
    >
      {renderFolder(rootId, 0, new Set())}
    </div>
  )
}

/**
 * A folder: the press that opens it, the box that carries everything under it,
 * and the two bulk presses.
 *
 * `state` is the selection's answer about the files inside (all, some, none), so
 * the box summarises the rows drawn below it and holds no value of its own.
 */
export function FolderRow({
  folder,
  depth,
  state,
  busy,
  selection,
  expanded,
  loading,
  onExpand
}: {
  folder: FolderResource
  depth: number
  state: FolderSelection
  /** A folder elsewhere is being read, so this one's box waits. */
  busy: boolean
  selection: FileSelection
  expanded: boolean
  loading: boolean
  onExpand: (folder: FolderResource) => void
}) {
  return (
    <div
      data-slot="folder-row"
      className={ROW_CLASS}
      style={{ '--row-indent': indentOf(depth) } as CSSProperties}
    >
      <Button
        variant="plain"
        size="icon"
        className="size-5 shrink-0 border-0"
        aria-label={`${expanded ? 'Close' : 'Open'} ${folder.name}`}
        aria-expanded={expanded}
        onClick={() => onExpand(folder)}
      >
        <FolderCaret loading={loading} expanded={expanded} />
      </Button>

      <Checkbox
        panel
        checked={state === FolderSelection.All}
        indeterminate={state === FolderSelection.Some}
        aria-label={`Select ${folder.name} folder`}
        disabled={busy}
        onCheckedChange={() =>
          state === FolderSelection.All
            ? selection.removeFolder(folder)
            : void selection.selectFolder(folder)
        }
      />

      <FolderIcon className="text-muted-foreground" aria-hidden="true" />

      <span className="flex-1 truncate text-sm">{folder.name}</span>

      <div className="flex shrink-0 basis-full gap-1 pl-7">
        {state !== FolderSelection.All && (
          <Button
            variant="outline"
            size="sm"
            className="min-h-6 px-2 py-0 text-caption"
            disabled={busy}
            aria-label={`Select all files in ${folder.name}`}
            onClick={() => void selection.selectFolder(folder)}
          >
            {busy && selection.busyFolderId === folder.id
              ? 'Selecting…'
              : 'Select folder'}
          </Button>
        )}
        {state !== FolderSelection.None && (
          <Button
            variant="outline"
            size="sm"
            className="min-h-6 px-2 py-0 text-caption"
            aria-label={`Remove selected files in ${folder.name}`}
            onClick={() => selection.removeFolder(folder)}
          >
            Remove selected
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * A file: the box, the name, and the size the import would carry.
 *
 * A file is picked or it is not, so the box takes a boolean where a folder's
 * takes three answers. A file the import cannot carry is disabled and says why,
 * because a box that refuses without a reason reads as a broken row.
 */
export function FileRow({
  file,
  depth,
  selected,
  busy,
  selection
}: {
  file: FileResource
  depth: number
  selected: boolean
  /** A folder is being read, so every box waits. */
  busy: boolean
  selection: FileSelection
}) {
  const pickable = canSelectFile(file)
  return (
    <div
      data-slot="file-row"
      className={ROW_CLASS}
      style={{ '--row-indent': indentOf(depth) } as CSSProperties}
    >
      <span className="w-5" />

      <Checkbox
        panel
        checked={selected}
        aria-label={`Select ${file.name}`}
        disabled={!pickable || busy}
        onCheckedChange={() => selection.toggleFile(file)}
      />

      <FileIcon className="text-muted-foreground" aria-hidden="true" />

      <span className="flex-1 truncate text-sm">{file.name}</span>

      {!pickable && (
        <span
          data-slot="row-note"
          className="shrink-0 text-xs text-muted-foreground"
        >
          Empty or size unknown
        </span>
      )}
      {pickable && (
        <span
          data-slot="row-size"
          className="shrink-0 text-right text-xs leading-4 text-muted-foreground tabular-nums"
          title={
            file.converted
              ? `Converted from ${file.converted.label} on import`
              : undefined
          }
        >
          {file.converted ? 'converted' : formatBytes(file.size)}
        </span>
      )}
    </div>
  )
}
