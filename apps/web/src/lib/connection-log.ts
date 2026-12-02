import { getLogger } from '@logtape/logtape'

/**
 * What a person clicked, in the words the panel uses.
 *
 * The sign-in seams record what a *provider* did — a window opened, a code came
 * back, a request answered 503. This records the click and its outcome, so a report
 * can be replayed from the screen the person was on, for every drive, including the
 * ones that never reach an HTTP client.
 */
const log = getLogger(['sozos', 'app', 'ui'])

export function logConnectionStarted(provider: string): void {
  log.info('connecting to {provider}', { provider })
}

export function logConnectionSucceeded(provider: string): void {
  log.info('connected to {provider}', { provider })
}

export function logConnectionFailed(provider: string, message: string): void {
  log.warning('{provider} did not connect: {message}', { provider, message })
}

export function logConnectionRefused(provider: string, refusal: string): void {
  log.warning('{provider} cannot sign in from this build: {refusal}', {
    provider,
    refusal
  })
}
