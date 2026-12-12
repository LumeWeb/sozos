import { SignInKind } from '@sozos/cloud'
import { SignInConsentDialog } from './SignInConsentDialog'
import { SignInPromptDialog } from './SignInPromptDialog'
import type { SourceConnection } from './use-source-connection'

/**
 * The one dialog a drive's sign-in asks for, if it asks at all.
 *
 * Which dialog it is comes from the drive's own `signIn` declaration, so a drive
 * this build has never seen still signs in. This file names no provider and holds
 * no provider's fields.
 */
export function SignInDialogs({
  connection
}: {
  connection: SourceConnection
}) {
  const ask = connection.signIn
  if (!ask) return null
  if (ask.request.kind === SignInKind.Prompt)
    return (
      <SignInPromptDialog
        open
        onClose={connection.closeForm}
        prompt={ask.request.prompt}
        error={ask.error}
        busy={connection.busy}
        onSubmit={connection.answerSignIn}
      />
    )
  // A pick has no permission screen: what it connects to is on this machine, and
  // the control says so itself.
  if (ask.request.kind === SignInKind.Pick) return null
  const consent = ask.request.consent
  if (!consent) return null
  return (
    <SignInConsentDialog
      open
      onClose={connection.closeForm}
      consent={consent}
      onContinue={connection.acceptConsent}
    />
  )
}
