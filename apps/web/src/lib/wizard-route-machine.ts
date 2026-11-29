import { createMachine, interpret, state, transition } from 'robot3'

/**
 * Which URLs this app may show, projected from what is actually connected.
 *
 * The router has no conditions of its own. A screen asks whether its route is in
 * the set this projection returns, and a route that is not in it goes to the
 * route its phase belongs to. A deep link therefore cannot land someone on a
 * screen that has nothing to show.
 *
 * The evidence is live: a connection in memory, a reviewed selection, a run that
 * has started. Nothing here restores a session or reads a checkpoint. The Sia app
 * key is root authority and lives only in memory, so a reload ends it; a projection
 * that assumed otherwise would promise a session the app does not have.
 */

export type WizardEvidence = {
  /** The Sia side is open: writer, key and engine, as one session. */
  destinationConnected: boolean
  /** The drive is open, with the account it is reading as. */
  sourceConnected: boolean
  /**
   * A run has started for the plan on screen.
   *
   * That a plan exists is part of it: a status screen with no run is a URL with
   * nothing to report. A picked selection makes no difference here: the picker starts
   * with nothing picked, and reading the drive is its first act.
   */
  transferEntered: boolean
}

export type WizardPhase = 'home' | 'setup' | 'files' | 'transfer'

export type WizardRoute = 'connect' | 'files' | 'transfer'

const wizard = createMachine('home', {
  // One screen hosts both connections, so half a session belongs on it: the card
  // that is missing is the one to press, whichever half arrived first.
  home: state(transition('CONNECTED', 'setup')),
  setup: state(transition('BOTH_CONNECTED', 'files')),
  // Reading the drive is the picker's first act, so a picker with nothing picked yet
  // is a legal phase.
  files: state(transition('TRANSFER_STARTED', 'transfer')),
  transfer: state()
})

const routesByPhase: Record<WizardPhase, readonly WizardRoute[]> = {
  home: ['connect'],
  setup: ['connect'],
  files: ['connect', 'files'],
  transfer: ['connect', 'files', 'transfer']
}

/** Where a phase belongs, so a refusal sends the person somewhere. */
const hrefByPhase: Record<WizardPhase, string> = {
  home: '/',
  setup: '/connect',
  files: '/select-files',
  transfer: '/transfer'
}

export interface WizardProjection {
  phase: WizardPhase
  /** The routes this phase may show. */
  permitted: ReadonlySet<WizardRoute>
  /** Where this phase lives; a refused route goes here. */
  href: string
}

/**
 * The phase, the routes it may show, and where it lives.
 *
 * The sends are guarded by the evidence that implies them, so the order cannot matter:
 * a transition that does not belong to the current state does nothing. The transitions
 * are a table for that reason.
 */
export function wizardProjection(evidence: WizardEvidence): WizardProjection {
  const both = evidence.destinationConnected && evidence.sourceConnected
  const service = interpret(wizard, () => {})
  if (both || evidence.destinationConnected || evidence.sourceConnected)
    service.send('CONNECTED')
  if (both) service.send('BOTH_CONNECTED')
  if (both && evidence.transferEntered) service.send('TRANSFER_STARTED')
  const phase = service.machine.current as WizardPhase
  return {
    phase,
    permitted: new Set(routesByPhase[phase]),
    href: hrefByPhase[phase]
  }
}
