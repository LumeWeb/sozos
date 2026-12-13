import { useCallback, useEffect, useState } from 'react'
import {
  ExecutionStatus,
  PlanMechanism,
  type TransferCheckpoint
} from '@sozos/contracts'
import {
  createTransferStorage,
  isFinishedReview,
  previewConsentKey,
  readStoredCheckpoint
} from '@sozos/persist'
import { compactFinishedImports } from '@/lib/saved-imports'
import { readPreviewStates } from '@/lib/thumbnail-jobs'
import type { PreviewsSlice } from './previews'
import type { RunSlice } from './run'
import type { SelectionSlice } from './selection'

export interface SavedSlice {
  incomplete: TransferCheckpoint | null
  hasIncompleteMigration: boolean
  incompleteMigrationId: string | null
  /**
   * The drive the interrupted import was started against.
   *
   * Read from the checkpoint rather than from a published plan: the offer to pick one
   * up is shown before a plan exists, and which drive it is decides whether the
   * sentence asks for an account or for a folder.
   */
  incompleteMigrationAdapter: string | null
  hasSavedImports: boolean
  /** Saved-import discovery has finished at least once for this document. */
  savedImportsSettled: boolean
  checkpointError: string | null
  setIncomplete: (checkpoint: TransferCheckpoint | null) => void
  refreshSavedImports: () => void
  dismissIncompleteMigration: () => void
}

/**
 * Saved-import discovery: what this browser holds, and the one interrupted
 * migration offered back to the person.
 *
 * Dismissal crosses every other slice, so the provider composes this hook
 * last and hands the composed slices in: list state does not authorize deletion, and
 * dismissal only forgets local state.
 */
export function useSavedImports(options: {
  setIsResuming: (resuming: boolean) => void
  setMigrationError: (error: string | null) => void
  selection: SelectionSlice
  run: RunSlice
  previews: PreviewsSlice
}): SavedSlice {
  const { setIsResuming, setMigrationError, selection, run, previews } = options
  const {
    invalidatePreparation,
    setTransferPlan,
    setSelectedFiles,
    setIsPreviewResuming
  } = selection
  const { isImportActive, clearReport, clearTransferJob } = run
  const { setPreviewStates } = previews
  const [incomplete, setIncomplete] = useState<TransferCheckpoint | null>(null)
  const [hasSavedImports, setHasSavedImports] = useState(false)
  // Discovery is a pass over whatever this browser holds, and a person can ask for
  // another one. A pass answers the ask it was started for, so the listing counts
  // as read only while no newer ask is outstanding.
  const [savedImportsRevision, setSavedImportsRevision] = useState(0)
  const [settledFor, setSettledFor] = useState<number | null>(null)
  const savedImportsSettled = settledFor === savedImportsRevision
  const [checkpointError, setCheckpointError] = useState<string | null>(null)
  const refreshSavedImports = useCallback(
    () => setSavedImportsRevision((value) => value + 1),
    []
  )

  const dismissIncompleteMigration = useCallback(() => {
    if (isImportActive()) return
    invalidatePreparation()
    setIncomplete(null)
    setIsResuming(false)
    setIsPreviewResuming(false)
    setPreviewStates({})
    setTransferPlan(null)
    setSelectedFiles([])
    clearReport()
    clearTransferJob()
    setMigrationError(null)
  }, [
    isImportActive,
    invalidatePreparation,
    setIsResuming,
    setIsPreviewResuming,
    setPreviewStates,
    setTransferPlan,
    setSelectedFiles,
    clearReport,
    clearTransferJob,
    setMigrationError
  ])

  useEffect(() => {
    let cancelled = false
    async function discover() {
      const storage = await createTransferStorage('browser')
      // The sentence describes this pass. A record that has since been deleted or
      // repaired must not leave its warning on the screen for the rest of the
      // document.
      if (!cancelled) setCheckpointError(null)
      try {
        // A finished import no longer needs its journal, only the confirmation
        // it earned. Best effort: anything still being written, checked or
        // previewed stays exactly where it is. The ids it returns are the only
        // records left, so a second pass racing this one cannot publish a record
        // the first has already deleted.
        let remaining: string[]
        try {
          remaining = await compactFinishedImports(storage)
        } catch {
          // Compaction is best effort; an unreadable pass still has to list.
          remaining = (await storage.getKeys())
            .filter((key) => key.startsWith('transfer:'))
            .map((key) => key.slice('transfer:'.length))
        }
        const found: TransferCheckpoint[] = []
        const savedKeys = remaining.map((id) => `transfer:${id}`)
        if (!cancelled) setHasSavedImports(savedKeys.length > 0)
        /* oxlint-disable no-await-in-loop -- one checkpoint at a time: discovery reports what it has read so far */
        for (const key of savedKeys) {
          try {
            const checkpoint = await readStoredCheckpoint(
              storage,
              key.slice('transfer:'.length)
            )
            if (
              checkpoint &&
              checkpoint.plan.mechanism === PlanMechanism.Bytes &&
              !(await isFinishedReview(storage, checkpoint))
            ) {
              if (checkpoint.status !== ExecutionStatus.Completed)
                found.push(checkpoint)
              else if (
                await storage.hasItem(previewConsentKey(checkpoint.jobId))
              ) {
                const states = await readPreviewStates(storage, checkpoint.plan)
                if (
                  Object.values(states).some((sizes) =>
                    Object.values(sizes).some(
                      (state) =>
                        state === 'waiting' || state === 'needs-checking'
                    )
                  )
                )
                  found.push(checkpoint)
              }
            }
          } catch {
            if (!cancelled)
              setCheckpointError(
                'Some saved checkpoints could not be read. Saved data was not changed.'
              )
          }
        }
        /* oxlint-enable no-await-in-loop */
        found.sort(
          (a, b) => b.savedAt - a.savedAt || a.jobId.localeCompare(b.jobId)
        )
        if (!cancelled) {
          setIncomplete(found[0] ?? null)
          setSettledFor(savedImportsRevision)
        }
      } finally {
        await storage.dispose()
        if (!cancelled) setSettledFor(savedImportsRevision)
      }
    }
    void discover().catch(() => {
      // Unavailable storage is still an answer: the screen must not wait forever.
      if (!cancelled) {
        setCheckpointError('Saved migrations are unavailable in this browser.')
        setSettledFor(savedImportsRevision)
      }
    })
    return () => {
      cancelled = true
    }
  }, [savedImportsRevision])

  return {
    incomplete,
    hasIncompleteMigration: incomplete !== null,
    incompleteMigrationId: incomplete?.jobId ?? null,
    incompleteMigrationAdapter: incomplete?.plan.source.adapter ?? null,
    hasSavedImports,
    savedImportsSettled,
    checkpointError,
    setIncomplete,
    refreshSavedImports,
    dismissIncompleteMigration
  }
}
