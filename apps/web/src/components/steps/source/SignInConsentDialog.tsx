import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import type { SignInConsent } from '@sozos/cloud'
import { SignInCancel, SignInDialog } from './SignInDialog'

/**
 * A permission screen explained before it is opened.
 *
 * The provider's own consent screen cannot say why a scope is wide or where the data
 * goes, so this dialog describes both before the window opens. Every point here is
 * the drive's, in the drive's words.
 */
export function SignInConsentDialog({
  open,
  onClose,
  consent,
  onContinue
}: {
  open: boolean
  onClose: () => void
  consent: SignInConsent
  onContinue: () => void
}) {
  return (
    <SignInDialog
      open={open}
      onClose={onClose}
      title={consent.title}
      description={consent.description}
    >
      <div className="grid gap-3 [&_p]:m-0 [&_p]:leading-body">
        {consent.points.map((point) => (
          <p key={point.term}>
            <strong>{point.term}:</strong> {point.detail}
          </p>
        ))}
      </div>
      <DialogFooter>
        <SignInCancel onClick={onClose} />
        <Button type="button" size="app" onClick={onContinue}>
          {consent.submitLabel}
        </Button>
      </DialogFooter>
    </SignInDialog>
  )
}
