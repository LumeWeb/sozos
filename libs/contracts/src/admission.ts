/**
 * Evidence that a destination refused a call before it began, preserved across a
 * worker boundary.
 *
 * Comlink keeps an `Error`'s name and drops its custom fields, so the name holds
 * the meaning. A retry may treat this refusal as nothing sent, because the call did
 * not reach the destination.
 */
export const SIA_ADMISSION_REJECTED = 'SiaAdmissionRejected'

export function admissionRejected(message: string): Error {
  return Object.assign(new Error(message), { name: SIA_ADMISSION_REJECTED })
}

/** True for that exact evidence; a message that mentions it does not match. */
export function isAdmissionRejected(error: unknown): error is Error {
  return error instanceof Error && error.name === SIA_ADMISSION_REJECTED
}
