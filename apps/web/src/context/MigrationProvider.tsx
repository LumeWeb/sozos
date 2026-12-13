/** Connections remain memory-only; saved plans are restored only after explicit selection. */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type { CloudProvider } from '@sozos/cloud'
import type {
  AuthSession,
  ByteTransferPlan,
  FileResource,
  SiaPackedWriter
} from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import type { TransferCoordinator } from '@sozos/transfer'
import type { AccountMode } from '@/target-registry'
import type { PreviewStates } from '@/lib/thumbnail-jobs'
import { usePreviews } from './migration/previews'
import { useSourceSession } from './migration/sessions'
import type { SourceSession } from './migration/sessions'
import type { DestinationSession } from './migration/sessions'
import { useMigrationDestination } from './migration/destination'
import type { DestinationSlice } from './migration/destination'
import { useMigrationSelection } from './migration/selection'
import type { SelectionSlice } from './migration/selection'
import { useMigrationRun } from './migration/run'
import { ImportRunProvider } from './migration/import-run'
import type { RunSlice, TransferItemResults } from './migration/run'
import { useSavedImports } from './migration/saved'
import type { SavedSlice } from './migration/saved'
import { environmentHoldsACommit } from '@/lib/commit-probe'
import type { ImportFit } from '@/lib/import-fit'
import { startAnswer } from './migration/start-refusal'
import type { StartAnswer } from './migration/start-refusal'

export interface MigrationContextValue {
  sourceProvider: CloudProvider | null
  authSession: AuthSession | null
  destinationWriter: SiaStorageWriter | null
  authenticatedSdk: SiaPackedWriter | null
  selectedFiles: FileResource[]
  migrationPlan: ByteTransferPlan | null
  engine: TransferCoordinator | null
  /**
   * Whether a copy may start, and if not, the sentence to show. The start
   * throws this same answer, so a disabled button and a refused press cannot
   * name different reasons.
   */
  startAnswer: StartAnswer
  hasIncompleteMigration: boolean
  hasSavedImports: boolean
  /** Saved-import discovery has finished at least once for this document. */
  savedImportsSettled: boolean
  incompleteMigrationId: string | null
  /** The drive the interrupted import was started against, read from its checkpoint. */
  incompleteMigrationAdapter: string | null
  isResuming: boolean
  isPreviewResuming: boolean
  previewStates: PreviewStates
  /** Previews are a destination option, off until asked for. */
  makePreviews: boolean
  setMakePreviews(enabled: boolean): void
  isExecuting: boolean
  /** Pause asked for and not yet in effect: files already copying finish first. */
  pauseRequested: boolean
  pauseImport(): void
  continueImport(): void
  cancelImport(): Promise<void>
  /** The reviewed run against the account it writes to; null until measured. */
  importSpace: ImportFit | null
  setImportSpace(fit: ImportFit | null): void
  /** Job explicitly started in this document, never inferred from a saved checkpoint. */
  transferJobId: string | null
  checkpointError: string | null
  prepareMigration(): Promise<void>
  beginResume(jobId?: string): Promise<void>
  leaveResume(): Promise<void>
  finishReview(): Promise<void>
  startMigration(): Promise<TransferItemResults>
  generateRecoveryPhrase(providerUrl?: string): Promise<string>
  beginTargetAccess(
    targetKey: string,
    providerUrl: string,
    mode: AccountMode
  ): Promise<string>
  waitForTargetApproval(): Promise<void>
  completeTargetAccess(phrase: string): Promise<void>
  cancelTargetAccess(options?: { cancelRun?: boolean }): Promise<void>
  migrationError: string | null
  setMigrationError: (error: string | null) => void
  /** Opened whole: a provider always opens with the account reading it. */
  openSource(session: SourceSession): void
  closeSource(): void
  /** Opened whole, or closed whole: a writer always opens with its key. */
  openDestination(session: DestinationSession): void
  closeDestination(): void
  setSelectedFiles: (files: FileResource[]) => void
  setTransferPlan: (plan: ByteTransferPlan | null) => void
  dismissIncompleteMigration(): void
  refreshSavedImports(): void
}

const MigrationContext = createContext<MigrationContextValue | null>(null)

/**
 * Composes the migration slices.
 *
 * Slices are composed in dependency order. Two edges point backwards: the
 * destination asks the selection which plan is being resumed, and the selection
 * asks the run to leave a resume. Both are handed in as refs. Each ref points at the
 * slice its hook returned, so state still has one owner; the ref is only how an
 * event-time call reaches a slice composed later in the same render.
 *
 * The provider owns only what every slice shares: the source account, the
 * resume flag and the migration error.
 */
export function MigrationProvider({ children }: { children: ReactNode }) {
  const { source, openSource, closeSource } = useSourceSession()
  // One session, projected for the readers that need a part of it.
  const sourceProvider = source?.provider ?? null
  const authSession = source?.auth ?? null
  const [isResuming, setIsResuming] = useState(false)
  const [migrationError, setMigrationError] = useState<string | null>(null)
  // Asked once, off the render path: touching a block's worth of pages is a few
  // milliseconds on a desktop and more on a phone, so the probe runs after the first
  // paint. Until it answers, the run is treated as able to start — the refusal it
  // produces is the last one on the list, and the press repeats the question.
  const [commitFits, setCommitFits] = useState(true)
  useEffect(() => {
    const timer = window.setTimeout(
      () => setCommitFits(environmentHoldsACommit()),
      0
    )
    return () => window.clearTimeout(timer)
  }, [])

  const selectionRef = useRef<SelectionSlice | null>(null)
  const runRef = useRef<RunSlice | null>(null)
  const savedRef = useRef<SavedSlice | null>(null)

  const previews = usePreviews()
  const destination: DestinationSlice = useMigrationDestination({
    isResuming,
    selection: selectionRef,
    run: runRef
  })
  const selection: SelectionSlice = useMigrationSelection({
    sourceProvider,
    authSession,
    isResuming,
    closeSource,
    destination,
    run: runRef,
    saved: savedRef
  })
  const run: RunSlice = useMigrationRun({
    sourceProvider,
    isResuming,
    setIsResuming,
    closeSource,
    setMigrationError,
    destination,
    selection,
    previews,
    saved: savedRef
  })
  const saved: SavedSlice = useSavedImports({
    setIsResuming,
    setMigrationError,
    selection,
    run,
    previews
  })

  // Layout effects run before every passive effect, so the review child's
  // preparation effect always sees the slices composed above, even on mount.
  useLayoutEffect(() => {
    selectionRef.current = selection
    runRef.current = run
    savedRef.current = saved
  })

  return (
    <MigrationContext.Provider
      value={{
        sourceProvider,
        authSession,
        destinationWriter: destination.destinationWriter,
        authenticatedSdk: destination.authenticatedSdk,
        selectedFiles: selection.selectedFiles,
        migrationPlan: selection.migrationPlan,
        engine: destination.engine,
        startAnswer: startAnswer({
          source: sourceProvider,
          destination: destination.destinationWriter,
          session: destination.authenticatedSdk,
          engine: destination.engine,
          plan: selection.migrationPlan,
          running: run.isExecuting || (destination.engine?.isActive() ?? false),
          commitFits,
          space: run.importSpace
        }),
        hasIncompleteMigration: saved.hasIncompleteMigration,
        hasSavedImports: saved.hasSavedImports,
        savedImportsSettled: saved.savedImportsSettled,
        incompleteMigrationId: saved.incompleteMigrationId,
        incompleteMigrationAdapter: saved.incompleteMigrationAdapter,
        isResuming,
        isPreviewResuming: selection.isPreviewResuming,
        previewStates: previews.previewStates,
        makePreviews: previews.makePreviews,
        setMakePreviews: previews.setMakePreviews,
        isExecuting: run.isExecuting,
        pauseRequested: run.pauseRequested,
        pauseImport: run.pauseImport,
        continueImport: run.continueImport,
        cancelImport: run.cancelImport,
        importSpace: run.importSpace,
        setImportSpace: run.setImportSpace,
        transferJobId: run.transferJobId,
        checkpointError: saved.checkpointError,
        beginResume: run.beginResume,
        leaveResume: run.leaveResume,
        finishReview: selection.finishReview,
        prepareMigration: selection.prepareMigration,
        startMigration: run.startMigration,
        generateRecoveryPhrase: destination.generateRecoveryPhrase,
        beginTargetAccess: destination.beginTargetAccess,
        waitForTargetApproval: destination.waitForTargetApproval,
        completeTargetAccess: destination.completeTargetAccess,
        cancelTargetAccess: destination.cancelTargetAccess,
        migrationError,
        setMigrationError,
        openSource,
        closeSource,
        openDestination: destination.openDestination,
        closeDestination: destination.closeDestination,
        setSelectedFiles: selection.setSelectedFiles,
        setTransferPlan: selection.setTransferPlan,
        dismissIncompleteMigration: saved.dismissIncompleteMigration,
        refreshSavedImports: saved.refreshSavedImports
      }}
    >
      <ImportRunProvider
        subscribe={run.subscribeReport}
        reviewedPlan={selection.migrationPlan}
      >
        {children}
      </ImportRunProvider>
    </MigrationContext.Provider>
  )
}

export function useMigration(): MigrationContextValue {
  const context = useContext(MigrationContext)
  if (!context)
    throw new Error('useMigration must be used within MigrationProvider')
  return context
}
