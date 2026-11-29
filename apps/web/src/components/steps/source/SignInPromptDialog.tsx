import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SignInFieldKind, type SignInPrompt } from '@sozos/cloud'
import { SignInCancel, SignInDialog } from './SignInDialog'
import {
  ERROR_CLASS,
  FIELD_CLASS,
  FORM_CLASS,
  HELP_CLASS,
  formText
} from './sign-in-form'

/**
 * The values one drive needs, in a form drawn from what it declared.
 *
 * Every field here came from the drive: its key, its label, what the browser may
 * remember it as and what it accepts. The app adds two rules of its own (a
 * password is never trimmed, and a field the browser knows how to validate is
 * validated by the browser) and knows nothing about which drive asked.
 */
export function SignInPromptDialog({
  open,
  onClose,
  prompt,
  error,
  busy,
  onSubmit
}: {
  open: boolean
  onClose: () => void
  prompt: SignInPrompt
  /** What the drive said went wrong, in its own words. */
  error: string | null
  busy: boolean
  onSubmit: (values: Record<string, string>) => void
}) {
  return (
    <SignInDialog
      open={open}
      onClose={onClose}
      title={prompt.title}
      description={prompt.description}
    >
      <form
        className={FORM_CLASS}
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const values = Object.fromEntries(
            prompt.fields.map((field) => {
              const typed = formText(data, field.name)
              return [
                field.name,
                field.kind === SignInFieldKind.Password ? typed : typed.trim()
              ]
            })
          )
          onSubmit(values)
        }}
      >
        {prompt.fields.map((field) => (
          <label key={field.name} className={FIELD_CLASS}>
            {field.label}
            <Input
              type={field.kind}
              name={field.name}
              required
              {...(field.autoComplete
                ? { autoComplete: field.autoComplete }
                : {})}
              {...(field.placeholder ? { placeholder: field.placeholder } : {})}
            />
          </label>
        ))}
        {prompt.notes?.map((note) => (
          <p key={note} className={HELP_CLASS}>
            {note}
          </p>
        ))}
        {error && (
          <p role="alert" className={ERROR_CLASS}>
            {error}
          </p>
        )}
        <DialogFooter>
          <SignInCancel onClick={onClose} />
          <Button type="submit" size="app" disabled={busy}>
            {busy ? 'Connecting…' : prompt.submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </SignInDialog>
  )
}
