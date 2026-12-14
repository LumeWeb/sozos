import { isNetworkError, isTimeoutError } from 'ky'

/**
 * A failure about the source as a whole, rather than about one file.
 *
 * A 404, a 403, or a body that will not decode is an answer about the file the request
 * named: the review records it and copies the rest. A refused sign-in, or a request
 * that never reached the provider, is not — the next file fails the same way, so a
 * caller that would otherwise ask again for every file it named can stop instead.
 *
 * A 5xx is left out on purpose: a provider's error body can still name one file's
 * problem — Dropbox exports answer `retry_error` and `non_exportable` inside a failed
 * response — so that answer stays the adapter's to read.
 *
 * This library never decides to stop. It throws the class; a caller that wants to stop
 * asks `instanceof SourceUnavailable`.
 */
export class SourceUnavailable extends Error {
  /** The status that refused the request, or 0 when no answer arrived. */
  readonly status: number

  constructor(
    status: number,
    // An adapter that knows more than the status does says it here: Nextcloud's
    // browser reachability has two causes the status cannot separate, and its own
    // sentence names both.
    options?: { cause?: unknown; message?: string }
  ) {
    super(
      options?.message ??
        (status === 401
          ? 'The source rejected this sign-in. Reconnect it and try again.'
          : 'Sozos could not reach the source from this browser. Check your connection and try again.'),
      options
    )
    this.name = 'SourceUnavailable'
    this.status = status
  }
}

/**
 * Whether an error is the network stopping a request from being answered at all.
 *
 * A `fetch` in a browser rejects with a `TypeError` when it cannot reach the origin —
 * a missing CORS rule, a blocked request, an offline device — and ky names the same
 * failure `NetworkError` and its own deadline `TimeoutError`. They are the same thing
 * to a caller: no provider answered. One predicate, because a change to what counts
 * has to reach every adapter that asks.
 *
 * ky's errors are matched by class rather than by name, because a browser's own
 * `AbortSignal.timeout` aborts with a `DOMException` also named `TimeoutError`: that
 * is one file's slow read, and the review answers it as that file's.
 */
export function unreachable(error: unknown): boolean {
  return (
    error instanceof TypeError || isNetworkError(error) || isTimeoutError(error)
  )
}
