import { openSignInRelay } from '@sozos/onedrive'

/**
 * What the page says when the sign-in window cannot be opened.
 *
 * The page is opened *as* the sign-in window, so there is nobody else to tell:
 * the opener is a library waiting on a message that will never come.
 */
export const RELAY_FAILED =
  'Could not open the sign-in window. Close this and try again from Sozos.'

/**
 * Runs the drive's relay, and reports it rather than throwing.
 *
 * A throw here would leave the window showing "opening sign-in" forever with
 * nothing in it that a person could act on.
 */
export function startRelay(report: (message: string) => void): void {
  try {
    openSignInRelay()
  } catch (cause) {
    report(failureSentence(cause))
  }
}

/**
 * The sentence, with the library's own reason when it gave one.
 *
 * This page is opened *as* the sign-in window, so a person reading a failure
 * here is the only chance to learn why: `popup_relay_no_opener` and
 * `popup_blocked_by_browser` mean different things and need different fixes.
 */
function failureSentence(cause: unknown): string {
  const { errorCode, subError } = (cause ?? {}) as {
    errorCode?: unknown
    subError?: unknown
  }
  const reason = [errorCode, subError]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(' / ')
  return reason ? `${RELAY_FAILED} (${reason})` : RELAY_FAILED
}

// The site serves one popup relay page; which drive needs it, and which
// authority that page may reach, is the drive's own business.
startRelay((message) => {
  document.body.textContent = message
})
