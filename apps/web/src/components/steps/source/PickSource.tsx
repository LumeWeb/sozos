import { useRef, useState } from 'react'
import type { PickRequest } from '@sozos/cloud'
import type { LocalTree } from '@sozos/local-files'
import { Button } from '@/components/ui/button'
import { openPicker, treeOfDrop, treeOfInput } from '@/lib/local-pick'
import { mergeSelection } from '@/lib/local-selection'
import { ERROR_CLASS, HELP_CLASS } from './sign-in-form'

/**
 * The control a drive that connects by picking is drawn from.
 *
 * Which buttons and which words come from the drive's own declaration, so this file
 * names no provider. A drop is offered beside the buttons because dragging a folder
 * onto the page is how a person expects to add one.
 *
 * A pick adds to the selection rather than replacing it: a second folder is more of
 * the same copy, and the paths are what keep the two from claiming one another's
 * rows.
 */
export function PickSource({
  request,
  onPicked,
  onCancel,
  pick = openPicker
}: {
  request: PickRequest
  onPicked: (tree: LocalTree) => void
  onCancel: () => void
  /** The native picker, so a screen can be driven without one. */
  pick?: (request: PickRequest, folders: boolean) => Promise<File[] | null>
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
   * Adds a pick to what is held, or says why it could not be added.
   *
   * The merge runs here rather than inside the state update: a refusal thrown while
   * rendering escapes the screen and takes the error boundary with it, when what the
   * person needs is the path that collided and the selection they still have.
   */
  function add(tree: LocalTree) {
    setProblem(null)
    try {
      const merged = mergeSelection(added.current, tree)
      added.current = merged
      setHeld(merged)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  async function choose(folders: boolean) {
    setProblem(null)
    try {
      const files = await pick(request, folders)
      // A dismissal is not a failure: nothing was chosen and nothing is said.
      if (files === null) return
      // A picker that answered with no files chose a folder that holds none.
      if (files.length === 0) {
        setProblem('Nothing that can be copied was in that pick.')
        return
      }
      add(treeOfInput(files))
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  async function drop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    setProblem(null)
    try {
      const tree = await treeOfDrop({
        items: [...event.dataTransfer.items],
        files: [...event.dataTransfer.files]
      })
      // A browser that hands over no entries and no files, or a folder that held
      // none, would otherwise connect a drive with nothing to review in it.
      if (tree.files.size === 0) {
        setProblem('Nothing that can be copied was dropped.')
        return
      }
      add(tree)
    } catch (error) {
      // Two different folders that resolve to one path arrive here, and the
      // message names the path so the person can tell which pick to undo.
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  const chosen = held?.files.size ?? 0

  return (
    <div
      data-testid="pick-source"
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => void drop(event)}
      className={
        dragging
          ? 'grid gap-3 rounded border border-dashed p-4'
          : 'grid gap-3 p-4'
      }
    >
      <p className={HELP_CLASS}>{request.description}</p>
      <div className="flex flex-wrap gap-2">
        {request.targets !== 'folders' && (
          <Button type="button" onClick={() => void choose(false)}>
            {request.targets === 'both' ? 'Choose files' : request.label}
          </Button>
        )}
        {request.targets !== 'files' && (
          <Button type="button" onClick={() => void choose(true)}>
            {request.targets === 'both' ? 'Choose a folder' : request.label}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className={HELP_CLASS}>or drop files and folders here</p>
      {held && chosen > 0 && (
        <>
          <p className={HELP_CLASS}>
            {chosen === 1 ? '1 file ready' : `${chosen} files ready`}
          </p>
          <Button type="button" onClick={() => onPicked(held)}>
            {chosen === 1 ? 'Copy this file' : `Copy these ${chosen} files`}
          </Button>
        </>
      )}
      {problem && (
        <p role="alert" className={ERROR_CLASS}>
          {problem}
        </p>
      )}
    </div>
  )
}
