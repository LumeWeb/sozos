import { expect, it } from 'vitest'
import {
  leadFor,
  RunPhase,
  runPhase,
  type RunCounts
} from '@/components/steps/transfer/run-figures'

/**
 * The order of the answers, which is the phase.
 *
 * A file that cannot be confirmed is the question a person has to answer before
 * anything else: it may exist in Sia, so a retry would write it twice and a
 * removal could delete what is there. One still waiting is only work left.
 */

const counts = (overrides: Partial<RunCounts>): RunCounts => ({
  confirmed: 0,
  importing: 0,
  unknown: 0,
  pending: 0,
  stillCopying: 0,
  notCommitted: 0,
  ...overrides
})

const stopped = (overrides: Partial<RunCounts>) =>
  runPhase({
    isExecuting: false,
    hasSnapshot: true,
    pauseRequested: false,
    counts: counts(overrides),
    originalsComplete: false,
    previewIncomplete: false
  })

it('asks about a file nobody can confirm before counting the ones still waiting', () => {
  expect(stopped({ unknown: 1, pending: 3 })).toBe(RunPhase.Checking)
  expect(stopped({ pending: 3 })).toBe(RunPhase.Interrupted)
  expect(stopped({ unknown: 1 })).toBe(RunPhase.Checking)
})

it('only asks for the tab while bytes are still arriving', () => {
  expect(leadFor(RunPhase.Running)).toBe(
    'Keep this tab open while your files are copied.'
  )
  expect(leadFor(RunPhase.Pausing)).toBe(
    'Keep this tab open while your files are copied.'
  )
  expect(leadFor(RunPhase.Previews)).toBe(
    'Keep this tab open while image previews are made.'
  )
  for (const ended of [
    RunPhase.Nothing,
    RunPhase.Paused,
    RunPhase.Interrupted,
    RunPhase.Checking,
    RunPhase.Unconfirmed,
    RunPhase.Complete
  ])
    expect(leadFor(ended)).toBeUndefined()
})
