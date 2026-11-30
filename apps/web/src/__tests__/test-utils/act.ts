/**
 * `act` for a spec that drives a hook or a listener directly.
 *
 * React trusts `act(...)` only while `IS_REACT_ACT_ENVIRONMENT` says the page is
 * a test one, and the adapter that renders a component clears that declaration
 * after each of its own calls — so a spec calling `act` afterwards ran without it
 * and React printed "The current testing environment is not configured to
 * support act(...)" for the call. `whileDeclared` holds the declaration for the
 * length of the call, and `act-environment.ts` explains why it is counted.
 */
import { act as reactAct } from 'react'
import { whileDeclared } from './act-environment'

export function act<T>(run: () => T | Promise<T>): Promise<void> {
  return whileDeclared(() => Promise.resolve(reactAct(run as () => void)))
}
