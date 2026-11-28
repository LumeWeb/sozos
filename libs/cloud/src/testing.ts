/**
 * Test support for the provider adapters, on a subpath no runtime entry imports.
 *
 * A fake in the public entry is a fake the app can call in production, so these
 * live behind `@sozos/cloud/testing`.
 */
import type { AuthSession } from '@sozos/contracts'
import { vi, type Mock } from 'vitest'

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

export function createTestSession(
  overrides?: Partial<AuthSession>
): AuthSession {
  return {
    accessToken: 'test-token',
    refreshToken: 'test-refresh',
    expiresAt: Date.now() + 3600_000,
    scopes: ['files.read'],
    ...overrides
  }
}

export async function collectItems<T>(
  iterable: AsyncIterable<T>
): Promise<T[]> {
  const items: T[] = []
  for await (const item of iterable) items.push(item)
  return items
}

/** A fetch that answers from a queue, and answers 500 once the queue is empty. */
export function mockFetchQueue(
  responses: Response[]
): Mock<() => Promise<Response>> {
  return vi.fn(() => {
    const response = responses.shift()
    if (!response) return Promise.resolve(new Response(null, { status: 500 }))
    return Promise.resolve(response)
  })
}
