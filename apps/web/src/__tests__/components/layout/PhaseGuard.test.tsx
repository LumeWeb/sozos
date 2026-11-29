import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhaseGuard } from '@/components/layout/PhaseGuard'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * A deep link is shown only if the app is in the phase that owns it, and a link
 * that is not is answered with the route that phase lives on.
 *
 * The live state is stubbed at the context, which is where the guard reads it: one
 * variable per test, so each test claims one permission.
 */

const live = vi.hoisted(() => ({
  destinationConnected: false,
  sourceConnected: false,
  transferEntered: false
}))

vi.mock('@/context', () => ({
  useMigration: () => ({
    destinationWriter: live.destinationConnected ? {} : null,
    sourceProvider: live.sourceConnected ? { name: 'synthetic' } : null,
    migrationPlan:
      live.transferEntered || live.destinationConnected
        ? { id: 'job-1' }
        : null,
    engine: live.destinationConnected ? { isActive: () => false } : null,
    transferJobId: live.transferEntered ? 'job-1' : null
  })
}))

/** Where the router ended up, which is the whole subject of these tests. */
function Where() {
  const location = useLocation()
  return <p data-slot="where">{location.pathname}</p>
}

async function mount(start: string, route: 'files' | 'transfer') {
  return await render(
    <MemoryRouter initialEntries={[start]}>
      <Where />
      <Routes>
        <Route index element={<p>front door</p>} />
        <Route path="/connect" element={<p>setup</p>} />
        <Route
          path="/select-files"
          element={
            <PhaseGuard route="files">
              <p>picker</p>
            </PhaseGuard>
          }
        />
        <Route
          path="/transfer"
          element={
            <PhaseGuard route={route}>
              <p>run</p>
            </PhaseGuard>
          }
        />
      </Routes>
    </MemoryRouter>
  )
}

afterEach(() => {
  live.destinationConnected = false
  live.sourceConnected = false
  live.transferEntered = false
})

describe('a cold deep link', async () => {
  it.each(['/select-files', '/transfer'])(
    'sends %s to the front door rather than an empty screen',
    async (start) => {
      await mount(start, start === '/transfer' ? 'transfer' : 'files')
      await expect.element(page.getByText('front door')).toBeVisible()
      expect(page.getByText('/').element().textContent).toBe('/')
    }
  )
})

it('sends half a session to the screen that finishes it', async () => {
  live.sourceConnected = true
  await mount('/select-files', 'files')
  await expect.element(page.getByText('setup')).toBeVisible()
  expect(page.getByText('/connect').element().textContent).toBe('/connect')
})

it('shows the picker once both ends are live', async () => {
  live.destinationConnected = true
  live.sourceConnected = true
  await mount('/select-files', 'files')
  await expect.element(page.getByText('picker')).toBeVisible()
})

it('sends a picker reload at the status URL back to the picker, not the start', async () => {
  live.destinationConnected = true
  live.sourceConnected = true
  await mount('/transfer', 'transfer')
  await expect.element(page.getByText('picker')).toBeVisible()
  expect(page.getByText('/select-files').element().textContent).toBe(
    '/select-files'
  )
})

it('shows the run while it is reporting', async () => {
  live.destinationConnected = true
  live.sourceConnected = true
  live.transferEntered = true
  await mount('/transfer', 'transfer')
  await expect.element(page.getByText('run')).toBeVisible()
})
