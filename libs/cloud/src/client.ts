import { getLogger } from '@logtape/logtape'
import ky, { type KyInstance, type Options } from 'ky'
import { SourceUnavailable } from './unavailable'

export type { KyInstance, Options }

export interface AuthenticatedClientOptions {
  /**
   * The drive this client belongs to, as the category it logs under.
   *
   * A library that composes a client per provider names itself here, so
   * `?log=sozos.cloud=debug` reaches every provider's requests without anyone
   * maintaining a list of them.
   */
  provider?: string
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
 * `throwHttpErrors` is false so a provider reads the status and decides: a 404, a 403,
 * and an error body that names one file's problem are all answers about a file. The
 * answers that are not about a file are a refused sign-in and a request that never
 * arrived, and those reject with a `SourceUnavailable`.
 */
export function createAuthenticatedClient(
  options: AuthenticatedClientOptions
): KyInstance {
  const {
    fetch: fetchFn,
    getAccessToken,
    onUnauthorized,
    provider,
    retry = { limit: 0 },
    timeout = 30_000,
    kyOptions
  } = options

  // The drive names itself, so one spec reaches every provider's requests: the
  // category is composed here rather than declared in a list somewhere.
  const log = getLogger([
    'sozos',
    'cloud',
    ...(provider === undefined ? [] : [provider]),
    'http'
  ])
  /** When each request started, so a response can say how long it took. */
  const started = new WeakMap<Request, number>()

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
        started.set(request, Date.now())
        const token = getAccessToken()
        if (token) request.headers.set('Authorization', `Bearer ${token}`)
        return request
      }
    ],
    afterResponse: [
      async ({ request, options: resolved, response }) => {
        // The path, never the query: a signed URL carries the signature there, and
        // the sink is the wrong place to rely on for that.
        const url = new URL(request.url)
        const took = Date.now() - (started.get(request) ?? Date.now())
        const line = `{method} {path} {status} in {ms}ms`
        const detail = {
          method: request.method,
          path: `${url.origin}${url.pathname}`,
          status: response.status,
          ms: took
        }
        if (response.status >= 500) log.warning(line, detail)
        else log.debug(line, detail)
        // Once per request. A retried request that is refused again is a real
        // 401; re-entering this branch would start a renewal per retry, and each
        // renewal can open a sign-in window.
        if (response.status !== 401) return response
        // A refusal with no renewal to try, or one already tried, is the session
        // itself: the next file is refused the same way.
        if (!onUnauthorized || renewed.has(request))
          throw new SourceUnavailable(response.status)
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
        log.debug('renewing the session for {path}', {
          path: `${url.origin}${url.pathname}`
        })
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
          const answer = await (fetchFn ?? globalThis.fetch)(retried)
          // A renewal that did not help means the session is gone, not that the file
          // is: ask the person to reconnect instead of failing every file in turn.
          if (answer.status === 401) throw new SourceUnavailable(401)
          return answer
        } catch (error) {
          // The timer above is this branch's own, not ky's, so its abort carries a
          // plain error that no hook classifies: a renewed request that never came
          // back is the source being unreachable like any other. A caller's own
          // cancellation keeps travelling as itself.
          if (deadline.signal.aborted && !request.signal.aborted)
            throw new SourceUnavailable(0, { cause: error })
          throw error
        } finally {
          clearTimeout(timer)
        }
      }
    ]
  }

  return ky.create({
    ...(fetchFn ? { fetch: fetchFn } : {}),
    hooks: {
      ...hooks,
      // A request the provider never answered is the source being unreachable, and a
      // timeout is the same failure with a clock on it. ky names both, so the
      // distinction the caller needs is made once here.
      beforeError: [
        async ({ error }) => {
          if (error instanceof SourceUnavailable) return error
          if (
            error instanceof TypeError ||
            error.name === 'NetworkError' ||
            error.name === 'TimeoutError'
          )
            return new SourceUnavailable(0, { cause: error })
          return error
        }
      ]
    },
    retry,
    timeout,
    throwHttpErrors: false,
    ...kyOptions
  })
}
