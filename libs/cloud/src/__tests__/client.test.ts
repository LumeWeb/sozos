import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder, type LogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it, vi } from 'vitest'
import { createAuthenticatedClient } from '../client'
import { SourceUnavailable } from '../unavailable'

afterEach(() => {
  resetSync()
})

function collect(): LogRecorder {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [{ category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }]
  })
  return logs
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

/** Records the Authorization header of every request it answers. */
function recorder(answer: (call: number) => Response) {
  const seen: (string | null)[] = []
  const fetchFn = vi.fn(async (input: Request) => {
    seen.push(input.headers.get('Authorization'))
    return answer(seen.length)
  })
  return { seen, fetchFn: fetchFn as unknown as typeof globalThis.fetch }
}

it('carries the session token on every request', async () => {
  const { seen, fetchFn } = recorder(() => json({ ok: true }))
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'token'
  })
  await client.get('https://api.example.com/files')
  expect(seen).toEqual(['Bearer token'])
})

it('sends no Authorization header when the session has no token', async () => {
  const { seen, fetchFn } = recorder(() => json({ ok: true }))
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => undefined
  })
  await client.get('https://api.example.com/files')
  expect(seen).toEqual([null])
})

it('renews once and retries the same request with the new token', async () => {
  const { seen, fetchFn } = recorder((call) =>
    call === 1 ? new Response(null, { status: 401 }) : json({ ok: true })
  )
  const onUnauthorized = vi.fn(async () => 'fresh')
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'stale',
    onUnauthorized
  })
  const response = await client.get('https://api.example.com/files')
  expect(onUnauthorized).toHaveBeenCalledTimes(1)
  expect(response.status).toBe(200)
  // The retry sends the renewed token, not the stale one read again.
  expect(seen).toEqual(['Bearer stale', 'Bearer fresh'])
})

it('treats a second refusal as the answer instead of renewing again', async () => {
  // The loop guard. Without it a provider that always refuses would mint a
  // token per attempt, with a sign-in window inside each one.
  const { seen, fetchFn } = recorder(() => new Response(null, { status: 401 }))
  const onUnauthorized = vi.fn(async () => 'fresh')
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'stale',
    onUnauthorized
  })
  // A refusal that a renewal did not fix is not an answer about the file: the
  // session is gone, and the caller is told once instead of failing every file.
  await expect(
    client.get('https://api.example.com/files')
  ).rejects.toBeInstanceOf(SourceUnavailable)
  expect(onUnauthorized).toHaveBeenCalledTimes(1)
  expect(seen).toHaveLength(2)
})

it('gives simultaneous refusals one renewal to await', async () => {
  // A token expiry refuses every request in flight at once. Each refusal waits on
  // the renewal that is already happening: two renewals in flight make the
  // provider's own session guard refuse
  // the loser, so a page that read two files would fail although it renewed.
  let release: (token: string) => void = () => {}
  const renewal = new Promise<string>((resolve) => {
    release = resolve
  })
  const onUnauthorized = vi.fn(() => renewal)
  const { seen, fetchFn } = recorder((call) =>
    call <= 2 ? new Response(null, { status: 401 }) : json({ ok: true })
  )
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'stale',
    onUnauthorized
  })
  const first = client.get('https://api.example.com/a')
  const second = client.get('https://api.example.com/b')
  await vi.waitFor(() => expect(seen).toHaveLength(2))
  release('fresh')
  const answers = await Promise.all([first, second])
  expect(onUnauthorized).toHaveBeenCalledTimes(1)
  expect(answers.map((answer) => answer.status)).toEqual([200, 200])
  expect(seen).toEqual([
    'Bearer stale',
    'Bearer stale',
    'Bearer fresh',
    'Bearer fresh'
  ])
})

it('returns a refusal without renewing when no renewal is configured', async () => {
  const { fetchFn } = recorder(() => new Response(null, { status: 401 }))
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'stale'
  })
  await expect(
    client.get('https://api.example.com/files')
  ).rejects.toMatchObject({ name: 'SourceUnavailable', status: 401 })
  expect(fetchFn).toHaveBeenCalledTimes(1)
})

it("carries the caller's cancellation into the one renewed retry", async () => {
  const controller = new AbortController()
  const seen: Request[] = []
  const fetchFn = vi.fn(async (request: Request) => {
    seen.push(request)
    if (seen.length === 1) return new Response(null, { status: 401 })
    return json({ ok: true })
  })
  const client = createAuthenticatedClient({
    fetch: fetchFn as unknown as typeof globalThis.fetch,
    getAccessToken: () => 'old',
    onUnauthorized: async () => {
      // The person closes the dialog while the renewal is in the air.
      controller.abort()
      return 'new'
    }
  })

  // The cancellation is the outcome: the retry keeps the caller's signal.
  await expect(
    client.get('https://api.example.com/files', { signal: controller.signal })
  ).rejects.toThrow()

  expect(seen).toHaveLength(2)
  // Already aborted when it was dispatched. Without the signal the retry would
  // carry a fresh one, and it would outlive the cancellation by one round trip.
  expect(seen[1]!.signal.aborted).toBe(true)
})

it('ends a renewal that never answers', async () => {
  // ky's timeout races the fetch ky issues and clears itself once a response
  // arrives, so a retry issued from a hook carries no bound of its own. The
  // client's controller is what ends it, which the reason below names.
  vi.useFakeTimers()
  try {
    let calls = 0
    let dispatched!: (request: Request) => void
    const retried = new Promise<Request>((resolve) => {
      dispatched = resolve
    })
    const client = createAuthenticatedClient({
      timeout: 20,
      getAccessToken: () => 'old',
      onUnauthorized: async () => 'new',
      fetch: async (input) => {
        calls += 1
        if (calls === 1) return new Response(null, { status: 401 })
        const request = input as Request
        const { signal } = request
        dispatched(request)
        if (signal.aborted) return Promise.reject(signal.reason)
        return new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        })
      }
    })

    const pending = client.get('https://example.invalid/file')
    const request = await retried
    // The renewal is out with a bound of its own, and it has not fired yet.
    expect(request.signal.aborted).toBe(false)

    // Racing a later flush keeps a client that never ends the renewal a failing
    // assertion instead of a hanging test.
    const settled = await Promise.race([
      pending.then(
        () => 'answered',
        (reason: Error) => reason
      ),
      vi.advanceTimersByTimeAsync(60_000).then(() => 'still waiting')
    ])

    // A renewal that never answers is the source being unreachable, and the reason it
    // ended carries what the timer said.
    expect(settled).toBeInstanceOf(SourceUnavailable)
    expect((settled as SourceUnavailable).status).toBe(0)
    expect((settled as SourceUnavailable).cause).toMatchObject({
      message: 'Retry timed out'
    })
  } finally {
    vi.useRealTimers()
  }
})

it('does not truncate a renewed response body at the client timeout', async () => {
  let calls = 0
  const client = createAuthenticatedClient({
    timeout: 50,
    getAccessToken: () => 'old',
    onUnauthorized: async () => 'new',
    fetch: async (input) => {
      calls += 1
      if (calls === 1) return new Response(null, { status: 401 })
      const signal = (input as Request).signal
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            // A body that outlasts the client's timeout, as a large upload or a
            // slow download does.
            setTimeout(() => {
              controller.enqueue(new TextEncoder().encode('body'))
              controller.close()
            }, 120)
            signal.addEventListener('abort', () =>
              controller.error(signal.reason)
            )
          }
        })
      )
    }
  })
  const response = await client.get('https://example.invalid/file')
  expect(await response.text()).toBe('body')
})

/**
 * A request is what a connection is made of, and the report has to be able to say
 * which request failed without carrying the query string that signed it.
 */
it('records each response with its path and without its query', async () => {
  const logs = collect()
  const { fetchFn } = recorder(() => json({ ok: true }))
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'token',
    provider: 'dropbox'
  })
  await client.get('https://api.example.com/2/files/list?sv=secret&path=%2Fa')

  logs.assertLogged({
    category: 'sozos.cloud.dropbox.http',
    level: 'debug',
    message: /\/2\/files\/list/
  })
  expect(logs.records).toHaveLength(1)
  expect(logs.records[0]?.message.join('')).not.toContain('sv=secret')
})

it('records a server error as a warning, which is what a person asks about', async () => {
  const logs = collect()
  const { fetchFn } = recorder(() => json({ error: 'down' }, 503))
  const client = createAuthenticatedClient({
    fetch: fetchFn,
    getAccessToken: () => 'token',
    provider: 'google-drive'
  })
  // A server error is returned like any other answer: its body can still name one
  // file's problem, which is the adapter's to read.
  expect((await client.get('https://api.example.com/files')).status).toBe(503)

  logs.assertLogged({
    category: 'sozos.cloud.google-drive.http',
    level: 'warning',
    message: /503/
  })
  expect(logs.records).toHaveLength(1)
})

it('says the source is unreachable when the request never arrived', async () => {
  // A browser that cannot reach the provider and a request that timed out are one
  // failure to the person waiting for a review.
  const client = createAuthenticatedClient({
    fetch: (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof globalThis.fetch,
    getAccessToken: () => 'token'
  })
  await expect(
    client.get('https://api.example.com/files')
  ).rejects.toMatchObject({ name: 'SourceUnavailable', status: 0 })
})

it('says the same for a request that never answered in time', async () => {
  const client = createAuthenticatedClient({
    fetch: (() => new Promise<Response>(() => {})) as typeof globalThis.fetch,
    getAccessToken: () => 'token',
    timeout: 20
  })
  await expect(
    client.get('https://api.example.com/files')
  ).rejects.toMatchObject({ name: 'SourceUnavailable', status: 0 })
})

it('classifies a renewed attempt whose connection drops', async () => {
  // The renewal worked and the connection failed on the retry. That attempt is a raw
  // fetch issued from inside a hook, so whether it is classified at all is a claim
  // about ky's error pipeline, not about the status check above it.
  let calls = 0
  const client = createAuthenticatedClient({
    fetch: (async () => {
      calls += 1
      if (calls === 1) return new Response(null, { status: 401 })
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof globalThis.fetch,
    getAccessToken: () => 'stale',
    onUnauthorized: async () => 'fresh'
  })
  await expect(
    client.get('https://api.example.com/files')
  ).rejects.toMatchObject({ name: 'SourceUnavailable', status: 0 })
  expect(calls).toBe(2)
})
