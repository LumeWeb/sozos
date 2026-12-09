import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { CloudProvider } from '@sozos/cloud'
import {
  ExecutionStatus,
  messageOf,
  PlanMechanism,
  type ByteTransferPlan,
  type TransferProgress
} from '@sozos/contracts'
import { sameReviewedFiles, type TransferCoordinator } from '@sozos/transfer'
import {
  createTransferStorage,
  isFinishedReview,
  previewConsentKey,
  readStoredCheckpoint
} from '@sozos/persist'
import { previewsEnabled } from '@/lib/preview-preference'
import { beginPerfRun, finishPerfRun } from '@/lib/performance'
import { readPreviewStates, runImmediateThumbnails } from '@/lib/thumbnail-jobs'
import type { DestinationSlice } from './destination'
import type { PreviewsSlice } from './previews'
import type { SavedSlice } from './saved'
import type { SelectionSlice } from './selection'
import { environmentHoldsACommit } from '@/lib/commit-probe'
import { startAnswer } from './start-refusal'
import { sameImportFit, type ImportFit } from '@/lib/import-fit'

/** The results a run reports per item, as the engine publishes them. */
export type TransferItemResults = Awaited<
  ReturnType<TransferCoordinator['executeBytes']>
>

/** What a copy reports while it runs: how far it has got, and the plan it holds. */
export interface RunReport {
  progress: TransferProgress | null
  plan: ByteTransferPlan | null
  /**
   * Whether the run left a report of its own.
   *
   * Set where the run ends, so a screen reads what React holds rather than asking
   * the measurement module during a render.
   */
  measured: boolean
}

/** No copy has reported, or the report of the last one is spent. */
export const NO_REPORT: RunReport = {
  progress: null,
  plan: null,
  measured: false
}

/** How long a cancel waits for the commit it started to settle. */
export const CANCEL_WAIT_TICKS = 600
const CANCEL_TICK_MS = 50

/**
 * Wait for a run to stop, and say whether it did.
 *
 * `interrupt` stops the next item from opening; the item already in flight still
 * has to settle before the engine reports itself inactive. The wait is bounded
 * because the caller has to be able to say something either way: a destination is
 * not closed under a job that is still writing.
 */
export async function untilRunStops(
  isRunning: () => boolean,
  tick: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, CANCEL_TICK_MS))
): Promise<boolean> {
  /* oxlint-disable no-await-in-loop -- the flag this reads is cleared by the run it
     is waiting for, so there is nothing to run beside it. */
  for (let ticks = 0; ticks < CANCEL_WAIT_TICKS && isRunning(); ticks += 1)
    await tick()
  /* oxlint-enable no-await-in-loop */
  return !isRunning()
}

export interface RunSlice {
  isExecuting: boolean
  /** Pause asked for and not yet in effect: files already copying finish first. */
  pauseRequested: boolean
  /** Job explicitly started in this document, never inferred from a saved checkpoint. */
  transferJobId: string | null
  /** Listen to the copy's reports, starting with the last one it made. */
  subscribeReport: (listener: (report: RunReport) => void) => () => void
  clearReport: () => void
  isRunning: () => boolean
  isImportActive: () => boolean
  clearTransferJob: () => void
  pauseImport: () => void
  continueImport: () => void
  /** End a paused or writing run, resolving once it has stopped. */
  cancelImport: () => Promise<void>
  startMigration: (
    originalAccountsConfirmed?: boolean
  ) => Promise<TransferItemResults>
  beginResume: (jobId?: string) => Promise<void>
  leaveResume: () => Promise<void>
  /**
   * The reviewed run measured against the account it writes to.
   *
   * The review measures it, because only the review has the destination's answer
   * with each replaced copy's size. Null until it has.
   */
  importSpace: ImportFit | null
  setImportSpace: (fit: ImportFit | null) => void
}

/**
 * The run lifecycle: starting, pausing and resuming a transfer, and the guard
 * that keeps the tab from leaving while bytes are moving.
 *
 * `saved` composes after this slice, so the provider hands it in as a ref. It points
 * at the slice the hook returns, and is read when a user action fires.
 */
export function useMigrationRun(options: {
  sourceProvider: CloudProvider | null
  isResuming: boolean
  setIsResuming: (resuming: boolean) => void
  closeSource: () => void
  setMigrationError: (error: string | null) => void
  destination: DestinationSlice
  selection: SelectionSlice
  previews: PreviewsSlice
  saved: RefObject<SavedSlice | null>
}): RunSlice {
  const {
    sourceProvider,
    isResuming,
    setIsResuming,
    closeSource,
    setMigrationError,
    destination,
    selection,
    previews,
    saved
  } = options
  const {
    engine,
    destinationWriter,
    authenticatedSdk,
    client: clientRef,
    closeDestination,
    cancelTargetAccess,
    forgetTargetAccess
  } = destination
  const {
    migrationPlan,
    selectedFiles,
    isPreviewResuming,
    setTransferPlan,
    setSelectedFiles,
    setIsPreviewResuming,
    invalidatePreparation
  } = selection
  const { makePreviews, setPreviewStates } = previews
  const running = useRef(false)
  // A report belongs to the screen watching the copy, not to the provider: the
  // registry holds the last one so a screen mounted mid-run starts from it.
  const latestReport = useRef<RunReport>(NO_REPORT)
  const reportListeners = useRef(new Set<(report: RunReport) => void>())
  const publishReport = useCallback((next: RunReport) => {
    latestReport.current = next
    for (const listener of reportListeners.current) listener(next)
  }, [])
  const subscribeReport = useCallback(
    (listener: (report: RunReport) => void) => {
      reportListeners.current.add(listener)
      listener(latestReport.current)
      return () => {
        reportListeners.current.delete(listener)
      }
    },
    []
  )
  const clearReport = useCallback(
    () => publishReport(NO_REPORT),
    [publishReport]
  )
  // Three facts with different lifetimes: whether work is running, whether a
  // stop was asked for of it, and which checkpoint the status screen is about.
  // The job id outlives the run, because the screen that reports a finished
  // import is the same screen that watched it.
  const [importSpace, setImportSpaceState] = useState<ImportFit | null>(null)
  const [isExecuting, setIsExecuting] = useState(false)
  const [pauseRequested, setPauseRequested] = useState(false)
  const [transferJobId, setTransferJobId] = useState<string | null>(null)

  // The review republishes its measurement whenever it recomputes, and a plan can
  // arrive as a new object for decisions that did not change. State moves only
  // when the measurement does.
  const setImportSpace = useCallback((next: ImportFit | null) => {
    setImportSpaceState((previous) =>
      sameImportFit(previous, next) ? previous : next
    )
  }, [])
  const isRunning = useCallback(() => running.current, [])
  const isImportActive = useCallback(
    () => running.current || !!engine?.isActive(),
    [engine]
  )
  const clearTransferJob = useCallback(() => setTransferJobId(null), [])

  const beginResume = useCallback(
    async (jobId?: string): Promise<void> => {
      // Asked twice: once before the reads, and again before the teardown six
      // awaits later. A copy that started in between writes through the transport
      // and the sessions this call is about to close.
      const refuseWhileRunning = () => {
        if (running.current || engine?.isActive())
          throw new Error('Migration already in progress')
      }
      refuseWhileRunning()
      const selectedId = jobId ?? saved.current?.incomplete?.jobId
      if (!selectedId) throw new Error('No saved migration is available')
      invalidatePreparation()
      const storage = await createTransferStorage('browser')
      try {
        const checkpoint = await readStoredCheckpoint(storage, selectedId)
        if (
          !checkpoint ||
          checkpoint.plan.mechanism !== PlanMechanism.Bytes ||
          (await isFinishedReview(storage, checkpoint))
        )
          throw new Error(
            'This saved migration is no longer available to resume'
          )
        const previewsOnly = checkpoint.status === ExecutionStatus.Completed
        if (
          previewsOnly &&
          !(await storage.hasItem(previewConsentKey(checkpoint.jobId)))
        )
          throw new Error(
            'The completed import did not include reviewed previews'
          )
        const savedPreviewStates = previewsOnly
          ? await readPreviewStates(storage, checkpoint.plan)
          : {}
        if (
          previewsOnly &&
          !Object.values(savedPreviewStates).some((sizes) =>
            Object.values(sizes).some(
              (state) => state === 'waiting' || state === 'needs-checking'
            )
          )
        )
          throw new Error('This saved import has no previews left to check')
        refuseWhileRunning()
        const previous = clientRef.current
        if (previous) await previous.transport.close()
        clientRef.current = null
        forgetTargetAccess()
        closeSource()
        closeDestination()
        setTransferPlan(checkpoint.plan)
        setSelectedFiles(
          checkpoint.plan.items.map((item) => item.selection.file)
        )
        publishReport({
          progress: checkpoint.progress,
          plan: null,
          measured: false
        })
        setTransferJobId(null)
        setMigrationError(null)
        setIsPreviewResuming(previewsOnly)
        setPreviewStates(savedPreviewStates)
        setIsResuming(true)
      } finally {
        await storage.dispose()
      }
    },
    [
      engine,
      clientRef,
      closeSource,
      closeDestination,
      forgetTargetAccess,
      invalidatePreparation,
      setSelectedFiles,
      setTransferPlan,
      setIsPreviewResuming,
      setPreviewStates,
      setMigrationError,
      publishReport,
      setIsResuming,
      saved
    ]
  )

  const leaveResume = useCallback(async (): Promise<void> => {
    if (!isResuming) return
    if (running.current || engine?.isActive())
      throw new Error('Cannot leave while an import is running')
    await cancelTargetAccess()
    invalidatePreparation()
    closeSource()
    setTransferPlan(null)
    setSelectedFiles([])
    clearReport()
    setIsResuming(false)
    setIsPreviewResuming(false)
    setPreviewStates({})
    setMigrationError(null)
    // Keep the saved checkpoint visible at home so review can be reopened.
  }, [
    isResuming,
    engine,
    cancelTargetAccess,
    invalidatePreparation,
    closeSource,
    setTransferPlan,
    setSelectedFiles,
    clearReport,
    setIsResuming,
    setIsPreviewResuming,
    setPreviewStates,
    setMigrationError
  ])

  const startMigration = useCallback(async (): Promise<TransferItemResults> => {
    // The same answer the button is disabled for, thrown so a press and a
    // screen cannot be refused for different reasons.
    const answer = startAnswer({
      source: sourceProvider,
      destination: destinationWriter,
      session: authenticatedSdk,
      engine,
      plan: migrationPlan,
      running: running.current || !!engine?.isActive(),
      // Asked here rather than read from a render: the press is where the answer is
      // acted on, and it is remembered after the first ask.
      commitFits: environmentHoldsACommit(),
      space: importSpace
    })
    if (!answer.ok) throw new Error(answer.reason)
    // The answer vouched for these, so the callback uses its copies and not
    // the nullable state it read them from.
    const source = answer.source
    const target = answer.destination
    const coordinator = answer.engine
    const initial = answer.plan
    // A converted file's reviewed length is measured, not picked, so identity
    // decides whether the selection changed.
    if (
      !isResuming &&
      !sameReviewedFiles(
        initial.items.map((item) => item.selection.file),
        selectedFiles
      )
    )
      throw new Error(
        'Selection changed since review. Return to Review & Confirm.'
      )
    running.current = true
    setTransferJobId(initial.id)
    setIsExecuting(true)
    setPauseRequested(false)
    setMigrationError(null)
    let unsubscribe = () => {}
    try {
      // Nobody may be asked to sign in while files are being copied. A lapsed token
      // becomes that file's answer ("reconnect and continue"), and the import keeps
      // moving.
      source.allowInteractiveAuth?.(false)
      // The snapshot arrives as a frozen copy of the coordinator's own view, so
      // the screen holds the plan it published rather than taking a second copy
      // of every item on every report.
      unsubscribe = coordinator.subscribe((snapshot) => {
        publishReport({
          progress: snapshot.progress,
          plan:
            snapshot.plan.mechanism === PlanMechanism.Bytes
              ? snapshot.plan
              : latestReport.current.plan,
          measured: latestReport.current.measured
        })
        if (snapshot.warning) setMigrationError(snapshot.warning)
      })
      const storage = clientRef.current ? await clientRef.current.storage : null
      // The stored preference decides: a callback created before the choice was
      // ticked still sees it, so a preview is not skipped because React handed the
      // call an older closure.
      const chosePreviews = makePreviews || previewsEnabled()
      if (storage && !isResuming && chosePreviews)
        await storage.setItem(previewConsentKey(initial.id), { version: 1 })
      beginPerfRun()
      publishReport({ ...latestReport.current, measured: false })
      // The answer is published where the run ends, whichever way it ends: a copy
      // that threw is the one somebody most wants a report of, and its spans are
      // still there to write one from.
      const results = isPreviewResuming
        ? []
        : await coordinator
            .executeBytes(initial, source, target)
            .finally(() => {
              // The run is over, so the line that says where its time went belongs
              // here, before the screen moves on to previews.
              publishReport({
                ...latestReport.current,
                measured: finishPerfRun()
              })
            })
      // A resumed import keeps whatever it decided when it started; a fresh one
      // follows the choice on the review screen.
      const wantsPreviews =
        chosePreviews ||
        !!(storage && (await storage.hasItem(previewConsentKey(initial.id))))
      if (storage && wantsPreviews) {
        const checkpoint = await readStoredCheckpoint(storage, initial.id)
        if (checkpoint?.plan.mechanism === PlanMechanism.Bytes) {
          const states = await runImmediateThumbnails(
            storage,
            checkpoint.plan,
            source,
            target,
            setPreviewStates
          )
          const unfinished = Object.values(states).some((sizes) =>
            Object.values(sizes).some(
              (state) => state === 'waiting' || state === 'needs-checking'
            )
          )
          if (!unfinished && checkpoint.status === ExecutionStatus.Completed)
            saved.current?.setIncomplete(null)
          // The pass a previews-only resume came back for is done. Clearing the
          // flag after a failed pass instead would send the next start down the
          // copy path, and a completed checkpoint refuses to be executed again.
          if (!unfinished) setIsPreviewResuming(false)
        }
      } else if (
        coordinator.getSnapshot()?.status === ExecutionStatus.Completed
      )
        saved.current?.setIncomplete(null)
      // The run is over, so its journal may already be compactable. Asking
      // discover again is what clears a finished import this session.
      saved.current?.refreshSavedImports()
      return results
    } catch (error) {
      setMigrationError(messageOf(error))
      throw error
    } finally {
      source.allowInteractiveAuth?.(true)
      unsubscribe()
      running.current = false
      setIsExecuting(false)
      setPauseRequested(false)
    }
  }, [
    engine,
    sourceProvider,
    destinationWriter,
    authenticatedSdk,
    isResuming,
    isPreviewResuming,
    migrationPlan,
    selectedFiles,
    importSpace,
    makePreviews,
    clientRef,
    publishReport,
    setPreviewStates,
    setMigrationError,
    setIsPreviewResuming,
    saved
  ])

  const pauseImport = useCallback(() => {
    if (!engine?.isActive()) return
    engine.pause()
    setPauseRequested(true)
  }, [engine])
  const continueImport = useCallback(() => {
    engine?.continue()
    setPauseRequested(false)
  }, [engine])
  /**
   * End a run that is paused or writing, and wait for it to stop.
   *
   * The engine is what holds the storage session open, and it is active exactly
   * while the copy or its pause is. This stops the next item from opening and waits
   * for the one in flight to settle. `running` is not what it waits on: the run
   * clears that only after its checkpoint read, thumbnails and saved-imports
   * refresh, which `interrupt` cannot shorten. Nothing already committed is undone;
   * the plan keeps the receipts for what it wrote.
   */
  const cancelImport = useCallback(async () => {
    if (!engine) return
    engine.interrupt()
    setPauseRequested(false)
    await untilRunStops(() => !!engine?.isActive())
  }, [engine])

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (running.current || engine?.isActive()) event.preventDefault()
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [engine])

  return {
    isExecuting,
    pauseRequested,
    transferJobId,
    subscribeReport,
    clearReport,
    isRunning,
    isImportActive,
    clearTransferJob,
    pauseImport,
    continueImport,
    cancelImport,
    startMigration,
    beginResume,
    leaveResume,
    importSpace,
    setImportSpace
  }
}
