import { expect, it } from 'vitest'
import {
  collectItems,
  createTestSession,
  jsonResponse,
  mockFetchQueue
} from '../testing'

it('answers from its queue and then refuses to invent a response', async () => {
  const fetchFn = mockFetchQueue([jsonResponse({ page: 1 })])
  expect(await (await fetchFn()).json()).toEqual({ page: 1 })
  expect((await fetchFn()).status).toBe(500)
})

it('drains an async iterable in order', async () => {
  async function* counted() {
    yield 1
    yield 2
  }
  expect(await collectItems(counted())).toEqual([1, 2])
})

it('builds a session a provider will accept', () => {
  expect(createTestSession()).toMatchObject({
    accessToken: 'test-token',
    scopes: ['files.read']
  })
  expect(createTestSession({ accessToken: 'other' }).accessToken).toBe('other')
})
