import { expect, it } from 'vitest'
import type { ByteTransferPlan, SiaPackedWriter } from '@sozos/contracts'
import type { CloudProvider } from '@sozos/cloud'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import type { TransferCoordinator } from '@sozos/transfer'
import {
  START_REFUSALS,
  startAnswer,
  type StartFacts
} from '@/context/migration/start-refusal'

/**
 * One question, one owner, one sentence.
 *
 * Each fact is asked about alone, because the button and the start both read
 * this answer and neither adds a clause of its own. A writer and its key are one
 * session, so neither half alone gets a sentence of its own.
 */

/** The sentence a refusal carries, so a test can read it without narrowing. */
function reason(answer: ReturnType<typeof startAnswer>): string | null {
  return answer.ok ? null : answer.reason
}

function facts(overrides: Partial<StartFacts> = {}): StartFacts {
  return {
    source: {} as CloudProvider,
    destination: {} as SiaStorageWriter,
    session: {} as SiaPackedWriter,
    engine: {} as TransferCoordinator,
    plan: { id: 'plan' } as ByteTransferPlan,
    running: false,
    commitFits: true,
    space: null,
    ...overrides
  }
}

it('says yes when every fact is present, and hands back what it vouched for', () => {
  const answer = startAnswer(facts())
  expect(answer.ok).toBe(true)
  // The start uses these, so a refusal and the narrowing are one check.
  if (answer.ok) {
    expect(answer.source).toBeTruthy()
    expect(answer.destination).toBeTruthy()
    expect(answer.session).toBeTruthy()
    expect(answer.engine).toBeTruthy()
    expect(answer.plan).toBeTruthy()
  }
})

it('refuses a run that is already going before anything else', () => {
  expect(reason(startAnswer(facts({ running: true })))).toBe(
    START_REFUSALS.running
  )
  // With everything else missing too: a run in progress is the situation.
  expect(
    reason(
      startAnswer({
        source: null,
        destination: null,
        session: null,
        engine: null,
        plan: null,
        running: true,
        commitFits: true,
        space: null
      })
    )
  ).toBe(START_REFUSALS.running)
})

it('names the session to restore, not a list of fields', () => {
  expect(reason(startAnswer(facts({ source: null })))).toBe(
    START_REFUSALS.source
  )
  // A writer without its key, and a key without its writer, are the same
  // refusal: they are one session and one of its halves is missing.
  expect(reason(startAnswer(facts({ destination: null })))).toBe(
    START_REFUSALS.destination
  )
  expect(reason(startAnswer(facts({ session: null })))).toBe(
    START_REFUSALS.destination
  )
})

it('refuses an engine nobody built, and a plan nobody reviewed', () => {
  expect(reason(startAnswer(facts({ engine: null })))).toBe(
    START_REFUSALS.engine
  )
  expect(reason(startAnswer(facts({ plan: null })))).toBe(START_REFUSALS.plan)
})

it('asks for the source before the destination', () => {
  // Both missing: the person is at the step that comes first.
  expect(reason(startAnswer(facts({ source: null, destination: null })))).toBe(
    START_REFUSALS.source
  )
})

it('refuses a device that cannot hold a block, and says it last', () => {
  // The probe answered no: nothing about connecting or reviewing would help.
  expect(reason(startAnswer(facts({ commitFits: false })))).toBe(
    START_REFUSALS.device
  )
  // Everything else wrong too: the fixable things are named first, because they
  // are what a person can act on.
  expect(reason(startAnswer(facts({ plan: null, commitFits: false })))).toBe(
    START_REFUSALS.plan
  )
})

it('refuses an import the account cannot hold, and says how much it is short', () => {
  // The review measured the run against the account it is about to write to. A
  // start that would run out of quota mid-copy is refused at the door instead.
  const fit = {
    peakBytes: 10,
    freedBytes: 0,
    pinnedBytes: 6,
    freeBytes: 2,
    neededBytes: 4,
    fits: false,
    shortBytes: 2
  }
  expect(reason(startAnswer(facts({ space: fit })))).toMatch(/2 B larger/)
  expect(reason(startAnswer(facts({ space: fit })))).toMatch(/skip/i)
})

it('lets the run start when nothing could measure it', () => {
  // No account read is not the same answer as "it does not fit": the write itself
  // is the authority when nobody could ask.
  expect(startAnswer(facts({ space: null })).ok).toBe(true)
})
