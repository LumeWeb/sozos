import { useCallback, useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { DEFAULT_INDEXER_URL, type SiaPackedWriter } from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import { TransferCoordinator, browserJobLease } from '@sozos/transfer'
import { BrowserSiaTransport } from '@sozos/sia-worker'
import { createTransferStorage } from '@sozos/persist'
import { storageApplications } from '@/plugins'
import { createTargetAccess } from '@/target-access'
import { assertConnectionEndpoint, connectionEndpoint } from '@/provider-policy'
import { AccountMode } from '@/target-registry'
import { BIN_LIMITS } from '@/lib/bins'
import { deviceLanes } from '@/lib/lanes'
import { activeMeter, notePerfIndexer } from '@/lib/performance'
import type { RunSlice } from './run'
import type { SelectionSlice } from './selection'
import { useDestinationSession } from './sessions'
import type { DestinationSession } from './sessions'

/**
 * The owned client: one transport, one storage and one engine per endpoint.
 *
 * Exported so the run and the review can await storage from the same ownership
 * the destination holds, with one handle between them.
 */
export type DestinationClient = {
  endpoint: string
  transport: BrowserSiaTransport
  storage: ReturnType<typeof createTransferStorage>
  engine: Promise<TransferCoordinator>
}

export interface DestinationSlice {
  destinationWriter: SiaStorageWriter | null
  authenticatedSdk: SiaPackedWriter | null
  engine: TransferCoordinator | null
  client: RefObject<DestinationClient | null>
  /** Opened whole, or closed whole. */
  openDestination(session: DestinationSession): void
  closeDestination(): void
  generateRecoveryPhrase: (providerUrl?: string) => Promise<string>
  beginTargetAccess: (
    targetKey: string,
    providerUrl: string,
    mode: AccountMode
  ) => Promise<string>
  waitForTargetApproval: () => Promise<void>
  completeTargetAccess: (phrase: string) => Promise<void>
  cancelTargetAccess: (options?: { cancelRun?: boolean }) => Promise<void>
  /** Drop a pending approval without closing the transport. */
  forgetTargetAccess: () => void
}

/**
 * The Sia side of the migration: the connection to the storage provider and
 * the engine it owns.
 *
 * `selection` and `run` compose after this slice, so the provider hands them in as
 * refs. They point at the slices the hooks return, and are read when a user action
 * fires.
 */
export function useMigrationDestination(options: {
  isResuming: boolean
  selection: RefObject<SelectionSlice | null>
  run: RefObject<RunSlice | null>
}): DestinationSlice {
  const { isResuming, selection, run } = options
  const client = useRef<DestinationClient | null>(null)
  const targetFlow = useRef<ReturnType<
    typeof createTargetAccess<SiaStorageWriter>
  > | null>(null)
  const {
    destination: session,
    openDestination,
    closeDestination
  } = useDestinationSession()
  // One session, projected for the readers that only need a part of it. Nothing
  // may set these individually: a writer without its key cannot write.
  const destinationWriter = session?.writer ?? null
  const authenticatedSdk = session?.sdk ?? null
  const engine = session?.engine ?? null

  const getClient = useCallback((providerUrl?: string) => {
    const endpoint =
      providerUrl ?? import.meta.env.VITE_SIA_INDEXER_URL ?? DEFAULT_INDEXER_URL
    if (client.current && client.current.endpoint !== endpoint)
      throw new Error(
        'Finish or cancel the current storage-provider connection before switching'
      )
    if (!client.current) {
      // The hand-off between this side and the worker is part of a run, so the
      // transport measures it into the run's recorder rather than its own.
      const transport = new BrowserSiaTransport(endpoint, undefined, () =>
        activeMeter()
      )
      notePerfIndexer(endpoint)
      const storage = createTransferStorage('browser')
      client.current = {
        endpoint,
        transport,
        storage,
        // Lanes come from the device and from what one Sia upload costs. A stored plan
        // cannot hold one path twice, so replacements and copies are equally
        // independent.
        engine: storage.then(
          (store) =>
            new TransferCoordinator(store, browserJobLease, {
              // The same bins the status screen draws, from one definition.
              // A bin is a byte budget (four slabs: rounding is per bin, not per
              // file) and no meaningful file count, because small files fill the
              // slabs they share.
              grouping: BIN_LIMITS,
              // Rails are the commits this device can hold, from the budget the
              // destination writer reads too.
              rails: deviceLanes().rails,
              // A run that has not asked to be measured gets the meter that
              // records nothing, so the copy path reads the same either way.
              meter: activeMeter()
            })
        )
      }
    }
    return client.current
  }, [])
  const generateRecoveryPhrase = useCallback(
    async (providerUrl?: string) => {
      const owned = getClient(providerUrl)
      await owned.engine
      return owned.transport.generateRecoveryPhrase()
    },
    [getClient]
  )
  const beginTargetAccess = useCallback(
    async (
      targetKey: string,
      providerUrl: string,
      mode: AccountMode
    ): Promise<string> => {
      if (
        run.current?.isRunning() ||
        engine?.isActive() ||
        targetFlow.current ||
        destinationWriter
      )
        throw new Error(
          'Finish or cancel the current destination connection first'
        )
      const plan = selection.current?.migrationPlan
      // A saved import reconnects the account it was made against, whatever the
      // screen last had chosen.
      const endpoint = assertConnectionEndpoint(
        connectionEndpoint({
          resuming: isResuming,
          savedDeployment: plan?.destination.deployment,
          providerUrl
        })
      )
      if (isResuming && mode !== AccountMode.Existing)
        throw new Error('Reconnect the existing destination account to resume')
      const target = storageApplications.get(targetKey)
      if (!target) throw new Error('Choose a valid registered destination app')
      if (isResuming && plan?.destination.adapter !== target.key)
        throw new Error('Destination does not match the saved migration')
      const flow = createTargetAccess(getClient(endpoint).transport, target)
      targetFlow.current = flow
      try {
        return await flow.begin(mode)
      } catch (error) {
        if (targetFlow.current === flow) {
          targetFlow.current = null
          client.current = null
        }
        throw error
      }
    },
    [engine, getClient, destinationWriter, isResuming, run, selection]
  )

  const waitForTargetApproval = useCallback(async () => {
    if (!targetFlow.current)
      throw new Error('No destination approval is pending')
    await targetFlow.current.waitForApproval()
  }, [])

  const completeTargetAccess = useCallback(
    async (phrase: string) => {
      const flow = targetFlow.current
      const owned = client.current
      if (!flow || !owned) throw new Error('No destination approval is pending')
      const approval = await flow.finish(phrase)
      const readyEngine = await owned.engine
      if (client.current !== owned || targetFlow.current !== flow)
        throw new Error('Destination connection changed before completion')
      targetFlow.current = null
      openDestination({
        writer: approval.writer,
        sdk: approval.session,
        engine: readyEngine
      })
    },
    [openDestination]
  )

  const forgetTargetAccess = useCallback(() => {
    targetFlow.current = null
  }, [])

  const cancelTargetAccess = useCallback(
    async ({ cancelRun = false }: { cancelRun?: boolean } = {}) => {
      // A live engine holds this session open: the run it owns would resume into a
      // transport that is gone. Ending the run is what removes that job, so only a
      // caller that means to stop the copy asks for it. A cleanup that runs because
      // the screen went away closes what it owns and leaves the copy alone.
      if (engine?.isActive()) {
        if (!cancelRun)
          throw new Error('Cannot disconnect while an import is in progress')
        await run.current?.cancelImport()
        if (engine.isActive())
          throw new Error('Cannot disconnect while an import is still writing')
      }
      const flow = targetFlow.current
      const owned = client.current
      targetFlow.current = null
      client.current = null
      closeDestination()
      run.current?.clearTransferJob()
      if (owned) {
        try {
          if (flow) await flow.cancel()
          else await owned.transport.close()
        } catch (error) {
          owned.transport.dispose()
          throw error
        }
      }
    },
    [closeDestination, engine, run]
  )

  useEffect(
    () => () => {
      const owned = client.current
      client.current = null
      if (owned)
        void owned.transport.close().catch(() => owned.transport.dispose())
    },
    []
  )

  return {
    destinationWriter,
    authenticatedSdk,
    engine,
    client,
    openDestination,
    closeDestination,
    generateRecoveryPhrase,
    beginTargetAccess,
    waitForTargetApproval,
    completeTargetAccess,
    cancelTargetAccess,
    forgetTargetAccess
  }
}
