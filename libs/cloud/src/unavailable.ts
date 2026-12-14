/**
 * A failure about the source as a whole, rather than about one file.
 *
 * A 404 or a body that will not decode is an answer about the file the request named:
 * the review records it and copies the rest. A 401 that outlives a renewal, a server
 * error, or a request that never reached the provider is not — the next file will fail
 * the same way, so the caller stops instead of asking again for every file it named.
 *
 * The class exists so a caller can tell those apart without reading prose: the message
 * is what a person reads, and `instanceof` is how the review and the copy decide to stop.
 */
export class SourceUnavailable extends Error {
  /** The status that made the source unavailable, or 0 when no answer arrived. */
  readonly status: number

  constructor(
    status: number,
    // An adapter that knows more than the status does says it here: Nextcloud's
    // browser reachability has two causes the status cannot separate, and its own
    // sentence names both.
    options?: { cause?: unknown; message?: string }
  ) {
    super(options?.message ?? sentenceFor(status), options)
    this.name = 'SourceUnavailable'
    this.status = status
  }
}

/** Whether a status is the source answering about itself rather than about a file. */
export function unavailable(status: number): boolean {
  // 403 is left out on purpose: Google answers a 403 for a document it will not
  // download, and Drive turns that into a conversion, which is an answer about the
  // file. 401 and 5xx have no per-file meaning.
  return status === 401 || status >= 500
}

function sentenceFor(status: number): string {
  // 403 is here because the adapters that construct this for a refused credential
  // answer 403 too. The shared client never does: Google answers 403 about a file it
  // will not download, so that one stays the adapter's answer about that file.
  if (status === 401 || status === 403)
    return 'The source rejected this sign-in. Reconnect it and try again.'
  if (status >= 500)
    return 'The source is not answering right now. Try again in a moment.'
  return 'Sozos could not reach the source from this browser. Check your connection and try again.'
}
