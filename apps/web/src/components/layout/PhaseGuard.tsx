import type { ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { useMigration } from '@/context'
import { wizardProjection, type WizardRoute } from '@/lib/wizard-route-machine'

/**
 * One route, one question: may this phase show it?
 *
 * A screen wrapped here renders only when the phase it belongs to permits it,
 * and otherwise sends the person to the route that phase lives on. Someone who
 * has picked files but not started the run, and reloads the status URL, lands on
 * the picker; no route here is an entry point of its own.
 *
 * The evidence is read here, because it is the live state of the sessions and
 * the run: a prop would be a second copy of it, and the router would be back to
 * keeping two versions of the same answer in agreement.
 */
export function PhaseGuard({
  route,
  children
}: {
  route: WizardRoute
  children: ReactNode
}) {
  const {
    destinationWriter,
    sourceProvider,
    migrationPlan,
    engine,
    transferJobId
  } = useMigration()
  const projection = wizardProjection({
    destinationConnected: !!destinationWriter,
    sourceConnected: !!sourceProvider,
    // A run is entered for the plan on screen, not for a plan that used to be.
    transferEntered:
      !!engine && !!migrationPlan && transferJobId === migrationPlan.id
  })
  if (projection.permitted.has(route)) return <>{children}</>
  return <Navigate to={projection.href} replace />
}
