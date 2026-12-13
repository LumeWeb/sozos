import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import type { PickRequest } from '@sozos/cloud'
import { removeRoot, type LocalTree } from '@sozos/local-files'
import { Button } from '@/components/ui/button'
import { frameProgress } from '@/lib/frame-progress'
import { openPicker, type DroppedData, type Reading } from '@/lib/local-pick'
import {
  addToSelection,
  PickAddState,
  PickReadState,
  readDrop as readDropInto,
  readPick,
  type Picker,
  type PickRead
} from '@/lib/pick-selection'
import { ERROR_CLASS, HELP_CLASS } from './sign-in-form'

/** One top-level entry the selection holds, and how many files sit under it. */
interface Chosen {
  root: string
  files: number
}

const zone =
  'grid justify-items-center gap-2 rounded-xl border border-dashed border-line-strong bg-panel-sunken px-4 py-7 text-center'
const zoneOver = `${zone} border-accent-line bg-panel-soft`
const row =
  'flex items-center justify-between gap-3 rounded-control border border-line-soft bg-card px-3 py-2 text-left'

/**
 * Holds the selected top-level names, counting the files under each.
 *
 * A row is a name, not a pick: two picks that both land under `/Photos` are one line
 * with both their files, because a person looking for what they chose four presses
 * ago is looking for a folder they recognise. Undoing a row therefore takes
 * everything under that name. A row per file would be a list of a thousand lines and
 * a worse question than the one the person is answering.
 */
function chosenOf(tree: LocalTree | null): Chosen[] {
  if (!tree) return []
  return [...tree.roots]
    .sort((left, right) => left.localeCompare(right))
    .map((root) => ({
      root,
      files: [...tree.files.keys()].filter(
        (path) => path === `/${root}` || path.startsWith(`/${root}/`)
      ).length
    }))
}

function fileCount(tree: LocalTree | null): number {
  return tree?.files.size ?? 0
}

/**
 * The control a drive that connects by picking is drawn from.
 *
 * The shape is the one every file-upload screen arrives at: a drop target that is
 * the largest thing in the dialog, the buttons that open a native picker inside it,
 * and the chosen entries listed beneath with the count and the way to the copy. The
 * words come from the drive's own declaration, so this file names no provider.
 *
 * A pick adds to what is held, and each top-level name it lands under becomes one row
 * that can be taken back whole.
 */
export function PickSource({
  request,
  onPicked,
  onCancel,
  pick = openPicker,
  readDrop = readDropInto
}: {
  request: PickRequest
  onPicked: (tree: LocalTree) => void
  onCancel: () => void
  /** The native picker, so a screen can be driven without one. */
  pick?: Picker
  /** The drop reader, so a reading can be followed without a real folder. */
  readDrop?: (data: DroppedData, reading: Reading) => Promise<PickRead>
}) {
  const [problem, setProblem] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [held, setHeld] = useState<LocalTree | null>(null)
  /**
   * The selection as of the last add, not as of the last render.
   *
   * Two picks can finish before the screen redraws, and a merge that read the
   * rendered value would answer both against the same tree: the later answer would
   * replace the earlier one and its files would be copied by nobody.
   */
  const added = useRef<LocalTree | null>(null)
  /**
   * How many files the walk has read, or null when nothing is being read.
   *
   * A folder can hold enough files that reading it is visible, and reading it is the
   * one thing here that can be abandoned without losing what already arrived.
   */
  const [reading, setReading] = useState<number | null>(null)
  const stopReading = useRef<AbortController | null>(null)

  /** Reads a pick or a drop, then adds what arrived to the selection. */
  function take(read: PickRead) {
    if (read.at === PickReadState.Dismissed) return
    setProblem(null)
    if (read.at === PickReadState.Empty) {
      setProblem(read.problem)
      return
    }
    const grown = addToSelection(added.current, read.tree)
    if (grown.at === PickAddState.Refused) {
      setProblem(grown.problem)
      return
    }
    added.current = grown.selection
    setHeld(grown.selection)
  }

  async function choose(folders: boolean) {
    setProblem(null)
    take(await readPick(pick, request, folders))
  }

  async function dropped(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    // One reading at a time: a second would take the Stop away from the first and
    // leave it running with nothing able to end it.
    if (reading !== null) return
    const stop = new AbortController()
    stopReading.current = stop
    setReading(0)
    // A reading reports every file it takes; the screen can paint once a frame, so
    // the count is shown at that boundary rather than once per file.
    const shown = frameProgress((files) => {
      if (!stop.signal.aborted) setReading(files)
    })
    try {
      take(
        await readDrop(
          {
            items: [...event.dataTransfer.items],
            files: [...event.dataTransfer.files]
          },
          { signal: stop.signal, onProgress: shown }
        )
      )
    } finally {
      shown.cancel()
      if (stopReading.current === stop) stopReading.current = null
      setReading(null)
    }
  }

  /** Abandons a walk, keeping the files it had already read. */
  function halt() {
    stopReading.current?.abort()
  }

  /** Undoes one picked entry, keeping everything else that was picked. */
  function undo(root: string) {
    setProblem(null)
    const left = removeRoot(
      added.current ?? {
        files: new Map(),
        folders: new Set(),
        roots: new Set()
      },
      root
    )
    added.current = left
    setHeld(left)
  }

  const chosen = chosenOf(held)
  const files = fileCount(held)

  return (
    <div className="grid gap-3">
      <div
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => void dropped(event)}
        data-testid="pick-source"
        className={dragging ? zoneOver : zone}
      >
        <Upload size={22} aria-hidden="true" className="text-accent-ink" />
        <p className="m-0 text-sm font-bold">Drag and drop files and folders</p>
        <p className={HELP_CLASS}>or choose them from this computer</p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          {request.targets !== 'folders' && (
            <Button
              type="button"
              variant="soft"
              disabled={reading !== null}
              onClick={() => void choose(false)}
            >
              {request.targets === 'both' ? 'Choose files' : request.label}
            </Button>
          )}
          {request.targets !== 'files' && (
            <Button
              type="button"
              variant="soft"
              disabled={reading !== null}
              onClick={() => void choose(true)}
            >
              {request.targets === 'both' ? 'Choose a folder' : request.label}
            </Button>
          )}
        </div>
      </div>

      {reading !== null && (
        <div className={`${row} border-accent-line bg-panel-soft`}>
          <span className="min-w-0">
            <b className="block truncate text-sm font-bold">
              Reading…{' '}
              {reading === 1 ? '1 file' : `${reading.toLocaleString()} files`}
            </b>
            <small className="block text-xs text-ink-faint">
              Everything read so far is kept.
            </small>
          </span>
          <Button type="button" variant="plain" size="sm" onClick={halt}>
            Stop
          </Button>
        </div>
      )}

      <div className="grid gap-2">
        <p className="m-0 text-caption font-extrabold tracking-kicker text-ink-faint uppercase">
          Chosen
        </p>
        {chosen.length === 0 ? (
          <p className={HELP_CLASS}>Nothing chosen yet.</p>
        ) : (
          chosen.map((entry) => (
            <div key={entry.root} className={row}>
              <span className="min-w-0">
                <b className="block truncate text-sm font-bold">{entry.root}</b>
                <small className="block text-xs text-ink-faint">
                  {entry.files === 1 ? '1 file' : `${entry.files} files`}
                </small>
              </span>
              <Button
                type="button"
                variant="plain"
                size="sm"
                aria-label={`Remove ${entry.root}`}
                onClick={() => undo(entry.root)}
              >
                Remove
              </Button>
            </div>
          ))
        )}
      </div>

      {problem && (
        <p role="alert" className={ERROR_CLASS}>
          {problem}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-3">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          // A reading still running holds files this press would not send, so the
          // copy waits for the reading to end rather than send half a folder.
          disabled={files === 0 || reading !== null}
          onClick={() => held && onPicked(held)}
        >
          {files === 1 ? 'Copy 1 file' : `Copy ${files} files`}
        </Button>
      </div>
    </div>
  )
}
