import { StrictMode } from 'react'
import { act } from '@/__tests__/test-utils/act'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { createTransferStorage } from '@sozos/persist'
import type * as persist from '@sozos/persist'
import App from '@/App'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

vi.mock('@sozos/persist', async (importOriginal) => ({
  ...(await importOriginal<typeof persist>()),
  createTransferStorage: vi.fn(async () => {
    throw new Error('Callback must not open migration storage')
  })
}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

it('relays once under Strict Mode without mounting migration state or displaying the code', async () => {
  window.history.replaceState(
    null,
    '',
    '/?code=private-code&state=dropbox.private-state'
  )
  const postMessage = vi.fn()
  const close = vi.fn()
  vi.stubGlobal('close', close)
  vi.stubGlobal('opener', { postMessage, closed: false })
  await act(async () => {
    await render(
      <StrictMode>
        <MemoryRouter initialEntries={['/']}>
          <App />
        </MemoryRouter>
      </StrictMode>
    )
  })
  expect(postMessage).toHaveBeenCalledOnce()
  expect(postMessage).toHaveBeenCalledWith(
    {
      type: 'dropbox-auth-callback',
      state: 'dropbox.private-state',
      code: 'private-code'
    },
    window.location.origin
  )
  expect(createTransferStorage).not.toHaveBeenCalled()
  expect(window.location.search).toBe('')
  expect(close).toHaveBeenCalledOnce()
  expect(page.getByRole('status').element().textContent).toContain('Reply sent')
  expect(document.body.textContent).not.toContain('private-code')
})

it('rejects an unknown provider after stripping all callback parameters', async () => {
  window.history.replaceState(
    null,
    '',
    '/?code=private-code&state=unknown.nonce'
  )
  const postMessage = vi.fn()
  vi.stubGlobal('opener', { postMessage, closed: false })
  await act(async () => {
    await render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    )
  })
  expect(postMessage).not.toHaveBeenCalled()
  expect(window.location.search).toBe('')
  expect(page.getByRole('status').element().textContent).toContain('invalid')
  expect(createTransferStorage).not.toHaveBeenCalled()
})
