import { SignInKind } from '@sozos/cloud'
import { PickSource } from './PickSource'
import { SignInConsentDialog } from './SignInConsentDialog'
import { SignInDialog } from './SignInDialog'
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
  if (ask.request.kind === SignInKind.Pick)
    return (
      // A pick is answered in the same place as every other sign-in answer: over the
      // card, not between the cards, where it reads as a stray panel.
      <SignInDialog
        open
        onClose={connection.closeForm}
        title={ask.request.pick.label}
        description={ask.request.pick.description}
      >
        <PickSource
          // A pick belongs to the drive that asked for it: the same control showing
          // another drive's request must not connect it with the first drive's files.
          key={ask.provider}
          request={ask.request.pick}
          onPicked={connection.answerPick}
          onCancel={connection.closeForm}
        />
      </SignInDialog>
    )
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
