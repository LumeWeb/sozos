import type { CloudProvider } from '@sozos/cloud'
import type { ByteTransferPlan, SiaPackedWriter } from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import type { TransferCoordinator } from '@sozos/transfer'
import { formatBytes } from '@/lib/utils'
import type { ImportFit } from '@/lib/import-fit'

/**
 * The one answer to "may a copy start".
 *
 * A button that is disabled and a start that refuses ask the same question, so
 * they ask it here. The button reads the answer and is disabled for its reason;
 * `startMigration` reads the answer and throws the same reason, then uses the
 * sessions the answer vouches for. Both read the same answer, so the refusal on
 * screen and the refusal on press are one sentence.
 *
 * The scope is the sessions, the plan, and whether the environment can hold a
 * block at all. Whether the destination check has
 * finished and whether every conflict has an answer are the review's own
 * questions, asked by the screen that also has to draw them.
 *
 * Nothing here reads state, so each fact can be asked about alone.
 */

export interface StartFacts {
  /** The drive, and the account the walk is reading as. */
  source: CloudProvider | null
  /** The Sia writer the destination check produced. */
  destination: SiaStorageWriter | null
  /**
   * The app key's session. Set and cleared with `destination`, never apart:
   * two fields because two things need them, one session because a writer
   * without its key cannot write.
   */
  session: SiaPackedWriter | null
  engine: TransferCoordinator | null
  plan: ByteTransferPlan | null
  /** A run is going, by the screen's count or by the engine's own. */
  running: boolean
  /**
   * Whether this environment can hold one commit, asked before anything is
   * claimed. False only when the probe could not commit a block's worth.
   */
  commitFits: boolean
  /**
   * The reviewed run measured against the account it writes to.
   *
   * Null when nobody could read the account: no answer is not the same as a
   * refusal, so the write stays the authority.
   */
  space: ImportFit | null
}

/**
 * What a person can do about an import that will not fit.
 *
 * The shortfall is the number they act on, so it leads, and the two ways out are
 * named: free that much, or leave files out of the review.
 */
export function importFitRefusal(fit: ImportFit): string {
  const short = formatBytes(fit.shortBytes)
  return `This import is ${short} larger than your Sia storage has free. Free ${short} in your Sia app, or skip files in the review. Nothing has been uploaded or deleted.`
}

export const START_REFUSALS = {
  running: 'An import is already running. Wait for it to finish or pause it.',
  source: 'Connect your drive again before starting.',
  destination: 'Connect your Sia app again before starting.',
  engine: 'The Sia connection is not ready yet.',
  plan: 'Review your selection again before starting.',
  device:
    'This device does not have the memory to hold a block of this import. Close other tabs and try again, or start it from a device with more memory.'
} as const

/**
 * The sessions a start needs, present, or the sentence saying which to restore.
 *
 * A start that reads `ok` gets the non-null values it is about to use, so the
 * refusal and the narrowing are one check.
 */
export type StartAnswer =
  | {
      ok: true
      source: CloudProvider
      destination: SiaStorageWriter
      session: SiaPackedWriter
      engine: TransferCoordinator
      plan: ByteTransferPlan
    }
  | { ok: false; reason: string }

/**
 * The order is what a person acts on first: a run already going is the whole
 * situation, and only then is a missing session worth mentioning. The two
 * halves of the destination share one sentence because they are one session:
 * a writer with no key fails on the first block, not at the door.
 */
export function startAnswer(facts: StartFacts): StartAnswer {
  if (facts.running) return { ok: false, reason: START_REFUSALS.running }
  if (!facts.source) return { ok: false, reason: START_REFUSALS.source }
  if (!facts.destination || !facts.session)
    return { ok: false, reason: START_REFUSALS.destination }
  if (!facts.engine) return { ok: false, reason: START_REFUSALS.engine }
  if (!facts.plan) return { ok: false, reason: START_REFUSALS.plan }
  // The reviewed run against the account it writes to, before the device: a
  // person can free space or pick fewer files, and can do neither about memory.
  if (facts.space && !facts.space.fits)
    return { ok: false, reason: importFitRefusal(facts.space) }
  // Last, because it is the least actionable: everything else on the list is a
  // thing to connect or review, and this one is a thing the device cannot do.
  if (!facts.commitFits) return { ok: false, reason: START_REFUSALS.device }
  return {
    ok: true,
    source: facts.source,
    destination: facts.destination,
    session: facts.session,
    engine: facts.engine,
    plan: facts.plan
  }
}
