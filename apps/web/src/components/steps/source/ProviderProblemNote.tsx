import { Alert, AlertDescription } from '@/components/ui/alert'
import type { ProviderProblem } from '@/lib/build-provider'

/**
 * What a screen says when a drive cannot be started in this build.
 *
 * A missing client id and a provider that refused arrive here as the same shape, so
 * there is one treatment and one sentence. It sits in the card the drive belongs
 * to, because the drive is what failed and the rest of the screen is still the
 * screen.
 *
 * The note describes this drive alone. A configured client id does not make a
 * sign-in succeed: the provider, the network or the destination can still refuse.
 */
export function ProviderProblemNote({ problem }: { problem: ProviderProblem }) {
  return (
    <Alert variant="note">
      <AlertDescription>
        <b className="block">{problem.headline}</b>
        <p>{problem.detail}</p>
      </AlertDescription>
    </Alert>
  )
}
