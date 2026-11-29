/**
 * The three sign-in dialogs' shared parts.
 *
 * A sign-in form is a label above an input, a sentence under it and an error
 * where the failure lands. Three dialogs read the same three styles, so the
 * styles are named here and each dialog keeps only its own fields and words.
 */

export const FORM_CLASS = 'grid gap-3'
export const FIELD_CLASS = 'grid gap-1 text-body font-semibold'
export const HELP_CLASS = 'text-xs leading-body text-ink-faint'
export const ERROR_CLASS = 'text-xs leading-body text-ink-faint'

/** A submitted form value, or the empty string when the field was not sent. */
export function formText(data: FormData, name: string): string {
  const value = data.get(name)
  return typeof value === 'string' ? value : ''
}
