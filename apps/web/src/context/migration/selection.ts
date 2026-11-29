import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { inspectSelectedFile, type CloudProvider } from '@sozos/cloud'
import type {
  AuthSession,
  ByteTransferPlan,
  FileResource,
  SiaPackedWriter
} from '@sozos/contracts'
import type { TransferCoordinator } from '@sozos/transfer'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import { readPreviewStates } from '@/lib/thumbnail-jobs'
import type { DestinationSlice } from './destination'
import type { RunSlice } from './run'
import type { SavedSlice } from './saved'

type ReviewInputs = {
  engine: TransferCoordinator | null
  sourceProvider: CloudProvider | null
  destinationWriter: SiaStorageWriter | null
  authenticatedSdk: SiaPackedWriter | null
  authSession: AuthSession | null
  isResuming: boolean
  selectionKey: string
}
function sameReviewInputs(
  a: ReviewInputs | undefined,
  b: ReviewInputs
): boolean {
  return (
    [
      'engine',
      'sourceProvider',
      'destinationWriter',
      'authenticatedSdk',
      'authSession',
      'isResuming',
      'selectionKey'
    ] as const
  ).every((key) => a?.[key] === b[key])
}

export interface SelectionSlice {
  selectedFiles: FileResource[]
  migrationPlan: ByteTransferPlan | null
  isPreviewResuming: boolean
  setSelectedFiles: (files: FileResource[]) => void
  setTransferPlan: (plan: ByteTransferPlan | null) => void
  setIsPreviewResuming: (resuming: boolean) => void
  invalidatePreparation: () => void
  prepareMigration: () => Promise<void>
  finishReview: () => Promise<void>
}

/**
 * What is being reviewed: the selection, the prepared plan and the
 * generation/abort machinery that keeps a stale preparation from publishing.
 *
 * `run` and `saved` compose after this slice, so the provider hands them in as refs.
 * They point at the slices the hooks return, and are read when a user action fires.
 */
export function useMigrationSelection(options: {
  sourceProvider: CloudProvider | null
  authSession: AuthSession | null
  isResuming: boolean
  closeSource: () => void
  destination: DestinationSlice
  run: RefObject<RunSlice | null>
  saved: RefObject<SavedSlice | null>
}): SelectionSlice {
  const {
    sourceProvider,
    authSession,
    isResuming,
    closeSource,
    destination,
    run,
    saved
  } = options
  const {
    engine,
    destinationWriter,
    authenticatedSdk,
    client,
    cancelTargetAccess
  } = destination
  const [selectedFiles, setSelectedFiles] = useState<FileResource[]>([])
  const [migrationPlan, setTransferPlan] = useState<ByteTransferPlan | null>(
    null
  )
  const [isPreviewResuming, setIsPreviewResuming] = useState(false)

  // The key follows the selection, not the render: the provider re-renders on every
  // report, and the selection is what a review is compared against.
  const selectionKey = useMemo(
    () => JSON.stringify(selectedFiles),
    [selectedFiles]
  )
  const preparation = useRef<{
    active: boolean
    generation: number
    inputs: ReviewInputs | undefined
    request:
      | {
          generation: number
          promise: Promise<void>
          controller: AbortController
        }
      | undefined
  }>({ active: false, generation: 0, inputs: undefined, request: undefined })
  const invalidatePreparation = useCallback(() => {
    preparation.current.request?.controller.abort(
      new Error('Review inputs changed')
    )
    preparation.current.generation++
    preparation.current.request = undefined
  }, [])
  // Layout invalidation precedes the review child's passive preparation effect.
  // StrictMode's cleanup/setup replay with identical inputs preserves/coalesces
  // pending work; a real unmount leaves active=false and prevents publication.
  useLayoutEffect(() => {
    const owner = preparation.current
    owner.active = true
    const inputs: ReviewInputs = {
      engine,
      sourceProvider,
      destinationWriter,
      authenticatedSdk,
      authSession,
      isResuming,
      selectionKey
    }
    if (!sameReviewInputs(owner.inputs, inputs)) {
      invalidatePreparation()
      owner.inputs = inputs
      if (!isResuming) setTransferPlan(null)
    }
    return () => {
      owner.active = false
    }
  }, [
    engine,
    sourceProvider,
    destinationWriter,
    authenticatedSdk,
    authSession,
    isResuming,
    selectionKey,
    invalidatePreparation
  ])

  const prepareMigration = useCallback((): Promise<void> => {
    const owner = preparation.current
    const inputs: ReviewInputs = {
      engine,
      sourceProvider,
      destinationWriter,
      authenticatedSdk,
      authSession,
      isResuming,
      selectionKey
    }
    if (!owner.active || !sameReviewInputs(owner.inputs, inputs) || isResuming)
      return Promise.resolve()
    if (!engine || !sourceProvider || !destinationWriter)
      return Promise.reject(new Error('Reconnect endpoints before review'))
    if (owner.request?.generation === owner.generation)
      return owner.request.promise
    const request = {
      generation: owner.generation,
      promise: Promise.resolve(),
      controller: new AbortController()
    }
    const current = () =>
      owner.active &&
      owner.generation === request.generation &&
      owner.request === request &&
      // The owner's inputs are the committed tree's, and they carry the selection
      // key this request was built from: comparing the closure's own files to its
      // own key would say nothing, and saying it once per file costs the whole
      // selection each time.
      sameReviewInputs(owner.inputs, inputs)
    owner.request = request
    request.promise = engine
      .prepareBytes(
        sourceProvider,
        destinationWriter,
        selectedFiles,
        'root',
        async (file, preparedAt) => {
          if (!current())
            throw new Error('Review changed before source inspection')
          const output = await inspectSelectedFile(
            sourceProvider,
            file,
            preparedAt,
            request.controller.signal
          )
          if (!current())
            throw new Error('Review changed during source inspection')
          return output
        },
        request.controller.signal
      )
      .then(
        (plan) => {
          // prepareBytes durably saved this job, even if this review became obsolete.
          saved.current?.refreshSavedImports()
          if (current()) {
            setTransferPlan(plan)
            owner.request = undefined
          }
        },
        (error) => {
          if (current()) {
            owner.request = undefined
            throw error
          }
          // An obsolete error leaves the current review's error in place.
        }
      )
    return request.promise
  }, [
    engine,
    destinationWriter,
    authenticatedSdk,
    sourceProvider,
    authSession,
    selectedFiles,
    selectionKey,
    isResuming,
    saved
  ])

  const finishReview = useCallback(async (): Promise<void> => {
    if (
      !engine ||
      !migrationPlan ||
      run.current?.isRunning() ||
      engine.isActive() ||
      isPreviewResuming
    )
      throw new Error('This review cannot be finished yet')
    const storage = client.current ? await client.current.storage : null
    if (!storage) throw new Error('Saved review is unavailable')
    const previews = await readPreviewStates(storage, migrationPlan)
    if (
      Object.values(previews).some((sizes) =>
        Object.values(sizes).some(
          (state) => state === 'waiting' || state === 'needs-checking'
        )
      )
    )
      throw new Error(
        'Some image previews still need checking before this review can be finished'
      )
    await engine.finishWithoutWrites(migrationPlan)
    if (isResuming) await run.current?.leaveResume()
    else {
      await cancelTargetAccess()
      invalidatePreparation()
      closeSource()
      setTransferPlan(null)
      setSelectedFiles([])
      run.current?.clearReport()
    }
    saved.current?.setIncomplete(null)
  }, [
    engine,
    migrationPlan,
    isPreviewResuming,
    isResuming,
    client,
    cancelTargetAccess,
    invalidatePreparation,
    closeSource,
    run,
    saved
  ])

  return {
    selectedFiles,
    migrationPlan,
    isPreviewResuming,
    setSelectedFiles,
    setTransferPlan,
    setIsPreviewResuming,
    invalidatePreparation,
    prepareMigration,
    finishReview
  }
}
