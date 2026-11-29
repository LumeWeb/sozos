import { expect, it } from 'vitest'
import {
  wizardProjection,
  type WizardEvidence
} from '@/lib/wizard-route-machine'

/**
 * A URL is shown because the app is in the phase that owns it.
 *
 * The cold case is the first test: nothing connected means the app has no phase
 * of its own, so a typed deep link has nowhere to land but the welcome screen. The
 * rest are the phases, each asking for what its screen needs: the
 * picker asks for both connections and asks for no selection, because reading the
 * drive is what it does first.
 */

const empty: WizardEvidence = {
  destinationConnected: false,
  sourceConnected: false,
  transferEntered: false
}

it('starts at the welcome screen, where the setup screen is all that is legal', () => {
  const projection = wizardProjection(empty)
  expect(projection.phase).toBe('home')
  expect([...projection.permitted]).toEqual(['connect'])
  expect(projection.href).toBe('/')
})

it('opens the setup screen for either half, and never a drive screen', () => {
  for (const half of [
    { destinationConnected: true },
    { sourceConnected: true }
  ]) {
    const projection = wizardProjection({ ...empty, ...half })
    expect(projection.phase).toBe('setup')
    expect([...projection.permitted]).toEqual(['connect'])
    // Half a session is fixed on the screen that offers both halves.
    expect(projection.href).toBe('/connect')
  }
})

it('reaches the picker once both ends are live, with nothing picked yet', () => {
  const both = { ...empty, destinationConnected: true, sourceConnected: true }
  const projection = wizardProjection(both)
  expect(projection.phase).toBe('files')
  expect([...projection.permitted]).toEqual(['connect', 'files'])
  expect(projection.href).toBe('/select-files')
})

it('reaches the run only once a run has started', () => {
  const both = { ...empty, destinationConnected: true, sourceConnected: true }
  expect([...wizardProjection(both).permitted]).not.toContain('transfer')

  const running = wizardProjection({ ...both, transferEntered: true })
  expect(running.phase).toBe('transfer')
  expect([...running.permitted]).toEqual(['connect', 'files', 'transfer'])
  expect(running.href).toBe('/transfer')
})

it('reads evidence in any order, because a transition that does not belong does nothing', () => {
  const inOrder = wizardProjection({
    destinationConnected: true,
    sourceConnected: true,
    transferEntered: true
  })
  const scrambled = wizardProjection({
    transferEntered: true,
    sourceConnected: true,
    destinationConnected: true
  })
  expect(scrambled).toEqual(inOrder)
  // A run cannot be entered without both connections, whatever the claim says.
  expect(wizardProjection({ ...empty, transferEntered: true }).phase).toBe(
    'home'
  )
})
