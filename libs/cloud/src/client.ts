import ky, { type KyInstance, type Options } from 'ky'

export type { KyInstance, Options }

export interface AuthenticatedClientOptions {
  /** Absent or undefined means the platform's own fetch. */
  fetch?: typeof globalThis.fetch | undefined
  getAccessToken: () => string | undefined
  /** Renew the session and return the token to retry with. */
  onUnauthorized?: () => Promise<string>
  retry?: Options['retry']
  timeout?: number
  kyOptions?: Omit<Options, 'fetch' | 'hooks' | 'retry' | 'timeout'>
}

/**
 * A ky client that sends this session's bearer token and renews it once.
 *
 * `throwHttpErrors` is false so a provider reads the status and decides: a 401 or
 * a 404 is an answer about a file.
 */
export function createAuthenticatedClient(
  options: AuthenticatedClientOptions
): KyInstance {
  const {
    fetch: fetchFn,
    getAccessToken,
    onUnauthorized,
    retry = { limit: 0 },
    timeout = 30_000,
    kyOptions
  } = options

  /** Requests that have already been retried once after a renewal. */
  const renewed = new WeakSet<Request>()
  /**
   * The renewal in flight, if any.
   *
   * An expired token refuses every request in flight at once, so each refusal
   * would start its own renewal. Dropbox guards its session while renewing and
   * rejects the loser of that race with "your connection changed", which turns a
   * page reading two files into an error even though the renewal worked. Everyone
   * refused awaits this one promise.
   */
  let renewal: Promise<string> | undefined

  const hooks: Options['hooks'] = {
    beforeRequest: [
      ({ request }) => {
        const token = getAccessToken()
        if (token) request.headers.set('Authorization', `Bearer ${token}`)
        return request
      }
    ],
    afterResponse: [
      async ({ request, options: resolved, response }) => {
        // Once per request. A retried request that is refused again is a real
        // 401; re-entering this branch would start a renewal per retry, and each
        // renewal can open a sign-in window.
        if (response.status !== 401 || !onUnauthorized || renewed.has(request))
          return response
        // A sent body can be replayed only while it is still in hand. A streamed
        // upload is gone, so the request is refused.
        const body = resolved.body
        const replayable =
          body === undefined ||
          typeof body === 'string' ||
          body instanceof URLSearchParams ||
          body instanceof Uint8Array ||
          body instanceof ArrayBuffer ||
          body instanceof Blob
        if (!replayable) return response
        renewed.add(request)
        const token = await (renewal ??= onUnauthorized().finally(() => {
          // Cleared on success and on failure: a later refusal starts its own
          // renewal.
          renewal = undefined
        }))
        const headers = new Headers(request.headers)
        headers.set('Authorization', `Bearer ${token}`)
        // Built from the options, because `new Request(usedRequest)` throws on a
        // request that carried a body. Sent with this client's fetch, which keeps
        // the once-per-request guard and leaves the renewed token in place.
        const deadline = new AbortController()
        const timer = setTimeout(
          () => deadline.abort(new Error('Retry timed out')),
          timeout
        )
        const retried = new Request(request.url, {
          method: request.method,
          headers,
          redirect: request.redirect,
          credentials: request.credentials,
          // ky's timeout covers the fetch it issues, not this attempt issued from
          // inside a hook, so the renewal carries its own. It is armed for the
          // wait for a response and cleared once one arrives, because a timer
          // still running would abort the body transfer of a healthy response.
          signal: AbortSignal.any([request.signal, deadline.signal]),
          ...(body === undefined ? {} : { body: body as BodyInit })
        })
        // One attempt, not a new ky pipeline: re-entering the hooks from inside a
        // hook would renew again on the same refusal.
        try {
          return await (fetchFn ?? globalThis.fetch)(retried)
        } finally {
          clearTimeout(timer)
        }
      }
    ]
  }

  return ky.create({
    ...(fetchFn ? { fetch: fetchFn } : {}),
    hooks,
    retry,
    timeout,
    throwHttpErrors: false,
    ...kyOptions
  })
}
