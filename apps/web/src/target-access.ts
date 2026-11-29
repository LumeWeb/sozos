import type { SiaPackedWriter } from '@sozos/contracts'
import { isAdmissionRejected, type SiaTransport } from '@sozos/sia-worker'
import { safeApprovalUrl } from './provider-policy'
import {
  AccountMode,
  type RegisteredTarget,
  type TargetWriter
} from './target-registry'

/** Where an approval stands, from the request to the account being usable. */
enum Phase {
  Idle = 'idle',
  Connecting = 'connecting',
  Awaiting = 'awaiting',
  Waiting = 'waiting',
  Approved = 'approved',
  Registering = 'registering',
  Ready = 'ready',
  Cancelled = 'cancelled',
  /** Registration or initialisation failed, so the access is spent. */
  Ended = 'ended'
}

/** UI stages only; authorization, SDK ownership and registration live in the Sia access worker. */
export function createTargetAccess<Writer extends TargetWriter>(
  transport: SiaTransport,
  target: RegisteredTarget<Writer>
) {
  let phase: Phase = Phase.Idle
  let mode: AccountMode | null = null
  let writer: Writer | null = null
  let retirement: Promise<void> | null = null
  const isCancelled = () => phase === Phase.Cancelled
  const assertActive = () => {
    if (isCancelled()) throw new Error('Sia connection was cancelled')
  }
  return {
    async begin(chosen: AccountMode): Promise<string> {
      if (phase !== Phase.Idle)
        throw new Error('Sia connection has already begun')
      try {
        if (!target.modes.includes(chosen))
          throw new Error(`This app does not support ${chosen} identities`)
        writer = target.create()
        mode = chosen
        phase = Phase.Connecting
        await transport.initSia()
        assertActive()
        const url = await transport.connect(target.app, {
          existingOnly: chosen === AccountMode.Existing
        })
        assertActive()
        const approvedUrl = safeApprovalUrl(url)
        phase = Phase.Awaiting
        return approvedUrl
      } catch (error) {
        if (!isCancelled()) await this.cancel()
        throw error
      }
    },
    async waitForApproval(): Promise<void> {
      assertActive()
      if (phase !== Phase.Awaiting)
        throw new Error('No Sia approval is pending')
      phase = Phase.Waiting
      try {
        await transport.waitForApproval()
        assertActive()
        phase = Phase.Approved
      } catch (error) {
        if (!isCancelled()) phase = Phase.Ended
        throw error
      }
    },
    async finish(
      phrase: string
    ): Promise<{ writer: Writer; session: SiaPackedWriter }> {
      assertActive()
      if (phase !== Phase.Approved || !mode || !writer)
        throw new Error(
          'Sia approval must finish before recovery words are submitted'
        )
      phase = Phase.Registering
      let session: SiaPackedWriter
      try {
        session = await transport.register(phrase, {
          existingOnly: mode === AccountMode.Existing
        })
      } catch (error) {
        if (!isCancelled())
          phase = isAdmissionRejected(error) ? Phase.Approved : Phase.Ended
        throw error
      }
      try {
        assertActive()
        await writer.initialize(session)
        assertActive()
        phase = Phase.Ready
        return { writer, session }
      } catch (error) {
        if (!isCancelled()) phase = Phase.Ended
        throw error
      }
    },
    async cancel(): Promise<void> {
      if (retirement) return retirement
      if (phase === Phase.Ready)
        throw new Error('Connected sessions belong to the transfer owner')
      phase = Phase.Cancelled
      // Closing joins the provider's answer, and the provider is a machine
      // nobody here can hurry: an indexer that was asked and not answered keeps
      // the SDK call open for as long as it likes. Approval is consent, not
      // registration: the indexer holds it as a request it expires on its own,
      // and the app is added to the account only when the recovery words are
      // submitted. So an abandoned attempt leaves a request that lapses, no
      // session and no write, and the worker is the whole of it. Dropping it is
      // what returns the screen; an orderly close would return it when the
      // indexer decides.
      transport.dispose()
      retirement = Promise.resolve()
      return retirement
    }
  }
}
