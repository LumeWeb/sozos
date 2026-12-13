import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { MutableRefObject } from 'react'
import { messageOf } from '@sozos/contracts'
import type {
  FileResource,
  FolderResource,
  ResourceEntry
} from '@sozos/contracts'
import { useMigration } from '@/context'
import { frameProgress } from '@/lib/frame-progress'
import { plural } from '@/lib/many'
import { canSelectFile, collectSelectableFiles } from '@/lib/selectable-files'
import {
  folderSelection,
  pathsByFolder,
  type FolderSelection
} from './folder-state'

/**
 * Who is picking what.
 *
 * The screen has three ways to change the selection (a row, a folder, and
 * "everything"), and they must agree: a folder's box summarises the rows under
 * it, so picking a folder and then unpicking one of its files has to leave the
 * box saying "some of this folder". One hook is what makes the three agree,
 * with a single owner for the selection.
 *
 * Nothing here decides what is importable. The walk, and the refusals it raises
 * (an incomplete listing, an ambiguous hierarchy, more than five thousand items),
 * belong to `lib/selectable-files`, so a refusal read here is the same
 * refusal a later executor would meet.
 */

const ROOT: FolderResource = {
  id: 'root',
  name: 'All files',
  path: '/',
  parentId: ''
}

const detail = (cause: unknown) => messageOf(cause).replace(/[.!?]+$/, '')

/** What a walk is written into: the epoch it speaks for, and its abort handle. */
type WalkState = {
  epoch: MutableRefObject<number>
  walking: MutableRefObject<AbortController | null>
}

/**
 * Stop whatever walk is running, and retire its epoch so an answer that arrives
 * afterwards is not taken for the current one.
 */
function stopWalk(state: WalkState) {
  state.epoch.current++
  state.walking.current?.abort()
  state.walking.current = null
}

/** Which walk is running, and what it has looked at. */
export enum WalkKind {
  All = 'all',
  Folder = 'folder'
}

type Walk =
  | { kind: WalkKind.All; scanned: number }
  | { kind: WalkKind.Folder; id: string }

/** Whether the last press worked, and what it said. */
export enum SelectionTone {
  Ok = 'ok',
  Error = 'error'
}

export interface SelectionNotice {
  tone: SelectionTone
  message: string
}

export interface FileSelection {
  /** Every file the review would receive, in the order it was picked. */
  selectedFiles: FileResource[]
  selectedPaths: Set<string>
  /** What the last press said, said once, next to the list. */
  notice: SelectionNotice | null
  /** Entries the last walk stepped over, in the drive's words. */
  skipped: string[]
  /** The folder whose contents are being walked, if any. */
  busyFolderId: string | null
  /** A whole-drive walk is running: rows and buttons wait for it. */
  scanning: boolean
  /** Items the running whole-drive walk has looked at. */
  scannedCount: number
  folderState(folder: FolderResource): FolderSelection
  toggleFile(file: FileResource): void
  selectFolder(folder: FolderResource): Promise<void>
  removeFolder(folder: FolderResource): void
  /** Everything importable from `folder`, in one press. */
  selectEverything(firstChildren?: ResourceEntry[]): Promise<void>
  /** Abandons a whole-drive walk, leaving the selection as it was. */
  stopScan(): void
  /** Replace the selection with files another part of the screen found. */
  replaceSelection(files: FileResource[]): void
  clear(): void
}

export function useFileSelection(): FileSelection {
  const { sourceProvider, selectedFiles, setSelectedFiles } = useMigration()
  // One walk at a time: either a folder's contents or the whole drive, never
  // both, so one value says which and how far it has got.
  const [walk, setWalk] = useState<Walk | null>(null)
  // One answer to the last press: what worked, or why it did not. Both are the
  // same slot because a success does not outlive the failure that follows it.
  const [notice, setNotice] = useState<SelectionNotice | null>(null)
  // What the walk stepped over, in the drive's words. Kept beside the selection so
  // the screen can say which entries are not in it and why.
  const [skipped, setSkipped] = useState<string[]>([])
  const [knownPaths, setKnownPaths] = useState<Map<string, Set<string>>>(
    new Map()
  )
  const scanning = walk?.kind === WalkKind.All
  const scannedCount = walk?.kind === WalkKind.All ? walk.scanned : 0
  const busyFolderId = walk?.kind === WalkKind.Folder ? walk.id : null
  const selectedFilesRef = useRef(selectedFiles)
  // The ref is what a walk reads when its answer arrives and what a toggle merges
  // into, so it has to be current before the next press can happen: a layout effect
  // runs at commit, before paint and before any event handler.
  useLayoutEffect(() => {
    selectedFilesRef.current = selectedFiles
  }, [selectedFiles])
  // A walk that finishes after the selection moved on must not speak for it.
  const epoch = useRef(0)
  const walking = useRef<AbortController | null>(null)

  // Nothing this screen started may speak for it after it is gone.
  useEffect(() => () => stopWalk({ epoch, walking }), [])

  const selectedPaths = useMemo(
    () => new Set(selectedFiles.map((file) => file.path)),
    [selectedFiles]
  )

  /** Stop whatever walk is running: its answer is no longer about this screen. */
  const abandon = useCallback(() => {
    stopWalk({ epoch, walking })
    setWalk(null)
  }, [])

  const remember = useCallback((files: FileResource[], folder: string) => {
    setKnownPaths((previous) => {
      const next = new Map(previous)
      for (const path of next.keys())
        if (path === folder || path.startsWith(`${folder}/`)) next.delete(path)
      for (const [path, entries] of pathsByFolder(files))
        next.set(path, entries)
      return next
    })
  }, [])

  const folderState = useCallback(
    (folder: FolderResource): FolderSelection =>
      folderSelection(folder, knownPaths, selectedPaths),
    [knownPaths, selectedPaths]
  )

  const replaceSelection = useCallback(
    (files: FileResource[]) => {
      abandon()
      setSelectedFiles(files)
      // The note describes a walk. A selection replacing it has no walk behind it.
      setSkipped([])
    },
    [abandon, setSelectedFiles]
  )

  const toggleFile = useCallback(
    (file: FileResource) => {
      if (!canSelectFile(file)) return
      setNotice(null)
      if (selectedPaths.has(file.path)) {
        setSelectedFiles(
          selectedFilesRef.current.filter((picked) => picked.path !== file.path)
        )
        return
      }
      // A rename can keep its source id, so selecting the new path replaces the
      // obsolete selection and leaves one path under that id.
      setSelectedFiles([
        ...selectedFilesRef.current.filter(
          (picked) => picked.id !== file.id && picked.path !== file.path
        ),
        file
      ])
    },
    [selectedPaths, setSelectedFiles]
  )

  const selectFolder = useCallback(
    async (folder: FolderResource) => {
      if (!sourceProvider) return
      abandon()
      const turn = epoch.current
      const controller = new AbortController()
      walking.current = controller
      setWalk({ kind: WalkKind.Folder, id: folder.id })
      setNotice(null)
      setSkipped([])
      try {
        const { files, skipped: left } = await collectSelectableFiles(
          sourceProvider,
          folder,
          { signal: controller.signal }
        )
        if (controller.signal.aborted || turn !== epoch.current) return
        remember(files, folder.path)
        const paths = new Set(files.map((file) => file.path))
        const ids = new Set(files.map((file) => file.id))
        setSelectedFiles([
          ...selectedFilesRef.current.filter(
            (file) => !paths.has(file.path) && !ids.has(file.id)
          ),
          ...files
        ])
        setSkipped(left)
        setNotice({
          tone: SelectionTone.Ok,
          message: `${plural(files.length, 'file', 'files')} in ${folder.name} selected for review.`
        })
      } catch (cause) {
        if (!controller.signal.aborted && turn === epoch.current) {
          setSkipped([])
          setNotice({
            tone: SelectionTone.Error,
            message: `Couldn’t select ${folder.name}: ${detail(cause)}. Your selection hasn’t changed.`
          })
        }
      } finally {
        if (walking.current === controller) walking.current = null
        if (!controller.signal.aborted && turn === epoch.current) setWalk(null)
      }
    },
    [abandon, remember, setSelectedFiles, sourceProvider]
  )

  const selectEverything = useCallback(
    async (firstChildren?: ResourceEntry[]) => {
      if (!sourceProvider || scanning || busyFolderId !== null) return
      const turn = ++epoch.current
      const controller = new AbortController()
      walking.current = controller
      setNotice(null)
      setWalk({ kind: WalkKind.All, scanned: 0 })
      setSkipped([])
      // The walk counts every file; the screen can paint once a frame, so the
      // count is shown at that boundary instead of spending the walk on renders.
      const shown = frameProgress((count) => {
        if (!controller.signal.aborted)
          setWalk((running) =>
            running?.kind === WalkKind.All
              ? { kind: WalkKind.All, scanned: count }
              : running
          )
      })
      try {
        const { files, skipped: left } = await collectSelectableFiles(
          sourceProvider,
          ROOT,
          {
            ...(firstChildren ? { firstChildren } : {}),
            signal: controller.signal,
            onProgress: shown
          }
        )
        if (controller.signal.aborted || turn !== epoch.current) return
        remember(files, ROOT.path)
        setSkipped(left)
        setSelectedFiles(files)
        setNotice({
          tone: SelectionTone.Ok,
          message: `${plural(files.length, 'importable file is', 'importable files are')} selected for review.`
        })
      } catch (cause) {
        if (!controller.signal.aborted && turn === epoch.current) {
          setSkipped([])
          setNotice({
            tone: SelectionTone.Error,
            message: `Couldn’t select all files: ${detail(cause)}. Choose files manually.`
          })
        }
      } finally {
        shown.cancel()
        if (walking.current === controller) walking.current = null
        if (!controller.signal.aborted && turn === epoch.current) setWalk(null)
      }
    },
    [busyFolderId, remember, scanning, setSelectedFiles, sourceProvider]
  )

  const removeFolder = useCallback(
    (folder: FolderResource) => {
      epoch.current++
      walking.current?.abort()
      walking.current = null
      setWalk(null)
      setNotice(null)
      setSkipped([])
      setSelectedFiles(
        selectedFilesRef.current.filter(
          (file) => !file.path.startsWith(`${folder.path}/`)
        )
      )
    },
    [setSelectedFiles]
  )

  /**
   * Stops the whole-drive walk where it is.
   *
   * A walk over a large drive takes long enough that somebody changes their mind
   * during it, and the selection it would have replaced is still the one they have:
   * stopping leaves that untouched rather than committing half a drive.
   */
  const stopScan = useCallback(() => {
    abandon()
    setNotice({
      tone: SelectionTone.Ok,
      message: 'Selection stopped. Your selection is as it was.'
    })
  }, [abandon])

  const clear = useCallback(() => {
    replaceSelection([])
    setNotice(null)
    setSkipped([])
  }, [replaceSelection])

  return {
    selectedFiles,
    selectedPaths,
    notice,
    skipped,
    busyFolderId,
    scanning,
    scannedCount,
    folderState,
    toggleFile,
    selectFolder,
    removeFolder,
    selectEverything,
    stopScan,
    replaceSelection,
    clear
  }
}
