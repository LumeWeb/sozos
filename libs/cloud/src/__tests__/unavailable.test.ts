import { expect, it } from 'vitest'
import { SourceUnavailable, unreachable } from '../unavailable'

/**
 * The failure that is about the source rather than about a file.
 *
 * The line decides whether a review records a file and carries on or stops, so the
 * message is stated here rather than written out at each adapter.
 */

it('says a refused sign-in is something the person can fix', () => {
  expect(new SourceUnavailable(401).message).toBe(
    'The source rejected this sign-in. Reconnect it and try again.'
  )
  expect(new SourceUnavailable(401)).toMatchObject({
    name: 'SourceUnavailable',
    status: 401
  })
})

it('says a request that never arrived was unreachable', () => {
  // Zero is the status of a request the provider never answered: a browser that
  // cannot reach it, or one that timed out.
  expect(new SourceUnavailable(0).message).toBe(
    'Sozos could not reach the source from this browser. Check your connection and try again.'
  )
})

it('lets an adapter that knows more say its own sentence', () => {
  expect(
    new SourceUnavailable(0, { message: 'Nextcloud needs a CORS rule.' })
      .message
  ).toBe('Nextcloud needs a CORS rule.')
})

it('calls every name a browser gives a request that never arrived the same thing', () => {
  // A `fetch` rejection, ky's own name for it, and ky's deadline are one failure to a
  // caller: no provider answered.
  expect(unreachable(new TypeError('Failed to fetch'))).toBe(true)
  const named = (name: string) => Object.assign(new Error(name), { name })
  expect(unreachable(named('NetworkError'))).toBe(true)
  expect(unreachable(named('TimeoutError'))).toBe(true)
})

it('leaves an answer the provider gave alone', () => {
  expect(unreachable(new Error('Drive list failed: 404'))).toBe(false)
  expect(unreachable(new SourceUnavailable(401))).toBe(false)
  expect(unreachable('Failed to fetch')).toBe(false)
})
