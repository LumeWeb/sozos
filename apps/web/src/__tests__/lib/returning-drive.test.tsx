import { afterEach, expect, it } from 'vitest'
import {
  hasSignInResponse,
  rememberReturningDrive,
  takeReturningDrive
} from '@/lib/returning-drive'

afterEach(() => {
  sessionStorage.clear()
})

it('keeps which drive left and which screen it left from, for one load', () => {
  rememberReturningDrive('onedrive', '#/connect')
  expect(takeReturningDrive()).toEqual({
    name: 'onedrive',
    route: '#/connect'
  })
  // Read once: the page that comes back takes it, and a reload later is not a
  // return.
  expect(takeReturningDrive()).toBeNull()
})

it('refuses a note whose route is not a screen of this app', () => {
  // A note is storage, not a promise: anything can be in it, and a route that is
  // not a hash route would send the returning page somewhere that is not here.
  sessionStorage.setItem(
    'sozos.returning-drive',
    JSON.stringify({ name: 'onedrive', route: 'https://example.test/' })
  )
  expect(takeReturningDrive()).toBeNull()
})

it('recognises an answer in the fragment and in the query', () => {
  const read = (href: string) => hasSignInResponse(new URL(href))
  expect(read('https://sozos.example/#code=abc&state=xyz')).toBe(true)
  expect(read('https://sozos.example/?code=abc')).toBe(true)
  expect(read('https://sozos.example/?error=access_denied')).toBe(true)
  // A screen of the app is not an answer.
  expect(read('https://sozos.example/#/connect')).toBe(false)
  expect(read('https://sozos.example/')).toBe(false)
})
