import { expect, it } from 'vitest'
import { NetworkError, TimeoutError } from 'ky'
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

it('calls a request that never arrived unreachable, in ky’s own terms', () => {
  // A `fetch` rejection, ky's name for it, and ky's deadline are one failure to a
  // caller: no provider answered.
  expect(unreachable(new TypeError('Failed to fetch'))).toBe(true)
  const request = new Request('https://example.invalid/file')
  expect(
    unreachable(
      new NetworkError(request, { cause: new TypeError('fetch failed') })
    )
  ).toBe(true)
  expect(unreachable(new TimeoutError(request))).toBe(true)
})

it('does not read a file’s own timeout as the source being gone', () => {
  // `AbortSignal.timeout` aborts with a DOMException named `TimeoutError`, which is a
  // different error with the same name: one slow read, answered as that file's.
  expect(
    unreachable(new DOMException('The operation timed out.', 'TimeoutError'))
  ).toBe(false)
  expect(unreachable(new DOMException('Aborted', 'AbortError'))).toBe(false)
})

it('leaves an answer the provider gave alone', () => {
  expect(unreachable(new Error('Drive list failed: 404'))).toBe(false)
  expect(unreachable(new SourceUnavailable(401))).toBe(false)
  expect(unreachable('Failed to fetch')).toBe(false)
})
