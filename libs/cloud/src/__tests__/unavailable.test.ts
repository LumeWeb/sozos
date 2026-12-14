import { expect, it } from 'vitest'
import { SourceUnavailable, unavailable } from '../unavailable'

/**
 * Which answers are about the source, and which are about a file.
 *
 * The line decides whether a review stops or records the file and carries on, so it is
 * stated here rather than inferred from prose at each adapter.
 */

it('calls a refused sign-in and a server error a source-wide failure', () => {
  expect(unavailable(401)).toBe(true)
  expect(unavailable(500)).toBe(true)
  expect(unavailable(503)).toBe(true)
})

it('leaves a per-file answer to the adapter that named the file', () => {
  // A file that is gone, a file the provider will not download, a request the
  // destination rejected: each is about one file, and copying the rest is right.
  expect(unavailable(404)).toBe(false)
  expect(unavailable(403)).toBe(false)
  expect(unavailable(400)).toBe(false)
  expect(unavailable(429)).toBe(false)
})

it('says what the person can do about it', () => {
  expect(new SourceUnavailable(401).message).toBe(
    'The source rejected this sign-in. Reconnect it and try again.'
  )
  expect(new SourceUnavailable(403).message).toBe(
    'The source rejected this sign-in. Reconnect it and try again.'
  )
  expect(new SourceUnavailable(503).message).toBe(
    'The source is not answering right now. Try again in a moment.'
  )
  expect(new SourceUnavailable(0).message).toMatch(/could not reach the source/)
  expect(new SourceUnavailable(401)).toMatchObject({
    name: 'SourceUnavailable',
    status: 401
  })
})
