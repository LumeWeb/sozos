import { afterEach, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { act } from '@/__tests__/test-utils/act'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { ThemeProvider } from '@/context/ThemeProvider'
import { LeaveTransferProvider } from '@/components/layout/LeaveTransferGuard'
import { WizardLayout } from '@/components/layout/WizardLayout'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/** The frame reads the import it belongs to; a screen under test still needs those
 * slots present, even when the test is only about leaving. */
const frame = {
  sourceProvider: null,
  destinationWriter: null,
  selectedFiles: [],
  migrationPlan: null,
  progress: null
}
let migration: Record<string, unknown> = { ...frame }
vi.mock('@/context', () => ({
  useMigration: () => migration,
  useImportRun: () => ({ progress: null, migrationPlan: null })
}))
afterEach(() => {
  migration = { ...frame }
  mounted.length = 0
})

const mounted: string[] = []
/** A screen that does work on mount, like every real wizard step. */
function Probe({ name }: { name: string }) {
  useEffect(() => {
    mounted.push(name)
  }, [name])
  return <p>{name} screen</p>
}

function Status() {
  const navigate = useNavigate()
  return (
    <>
      <p>status screen</p>
      <Button variant="plain" size="app" onClick={() => navigate('/review')}>
        Open review again
      </Button>
    </>
  )
}

function tree(start = '/transfer') {
  return (
    <ThemeProvider>
      <MemoryRouter initialEntries={[start]}>
        <Routes>
          <Route
            element={
              <LeaveTransferProvider>
                <WizardLayout />
              </LeaveTransferProvider>
            }
          >
            <Route index element={<Probe name="home" />} />
            <Route path="/transfer" element={<Status />} />
            <Route path="/review" element={<Probe name="review" />} />
            <Route path="/saved-imports" element={<Probe name="saved" />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ThemeProvider>
  )
}

async function mount(start = '/transfer') {
  return await render(tree(start))
}

const copying = { isExecuting: true, previewStates: {} }

it('asks before a copy in flight loses its only report, and mounts nothing behind the question', async () => {
  migration = { ...frame, ...copying }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Open review again' }))
  await expect.element(page.getByRole('dialog')).toBeVisible()
  await expect
    .element(page.getByText(/only place that says which copies Sia confirmed/))
    .toBeVisible()
  await expect.element(page.getByText('status screen')).toBeVisible()
  // The screen they were going to must never get as far as running its work.
  expect(mounted).toEqual([])
})

it('stays on the status screen when told to', async () => {
  migration = { ...frame, ...copying }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Open review again' }))
  await expect.element(page.getByRole('dialog')).toBeVisible()
  await userEvent.click(
    page.getByRole('button', { name: 'Stay on this screen' })
  )
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
  await expect.element(page.getByText('status screen')).toBeVisible()
  expect(mounted).toEqual([])
})

it('goes where the person was going when leaving is what they chose', async () => {
  migration = { ...frame, ...copying }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Open review again' }))
  await expect.element(page.getByRole('dialog')).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Leave' }))
  await expect.element(page.getByText('review screen')).toBeVisible()
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
  // The screen arrives after the press, so its mount is recorded by then.
  await vi.waitFor(() => expect(mounted).toEqual(['review']))
})

it('closes the question once the copy it is about has stopped', async () => {
  migration = { ...frame, ...copying }
  const view = await mount()
  await userEvent.click(page.getByRole('button', { name: 'Open review again' }))
  await expect.element(page.getByRole('dialog')).toBeVisible()
  // The copy ends while the question is up. Nothing is running, so the question
  // has no premise — and it covers the report the person came for.
  migration = { ...frame, isExecuting: false, previewStates: {} }
  await act(async () => {
    await view.rerender(tree())
  })
  await expect.poll(() => page.getByRole('dialog').query()).toBeNull()
  await expect.element(page.getByText('status screen')).toBeVisible()
})

it('asks while previews are still being made, with no copy running', async () => {
  migration = {
    ...frame,
    isExecuting: false,
    previewStates: { item: { 64: 'confirmed', 512: 'waiting' } }
  }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Open review again' }))
  await expect
    .element(
      page.getByText(/only place that says which previews were confirmed/)
    )
    .toBeVisible()
  expect(mounted).toEqual([])
})

it('lets a finished import go without a question', async () => {
  migration = {
    ...frame,
    isExecuting: false,
    previewStates: { item: { 64: 'confirmed', 512: 'confirmed' } }
  }
  await mount()
  await userEvent.click(page.getByRole('button', { name: 'Open review again' }))
  await expect.element(page.getByText('review screen')).toBeVisible()
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
})

it('does not hold the door on a screen that is not the status screen', async () => {
  migration = { ...frame, ...copying }
  await mount('/saved-imports')
  await expect.element(page.getByText('saved screen')).toBeVisible()
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
})

it('warns the browser before a reload that would cut a copy short', async () => {
  migration = { ...frame, ...copying }
  await mount()
  const reload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(reload)
  expect(reload.defaultPrevented).toBe(true)
})

it('lets a reload through once nothing is executing', async () => {
  migration = { ...frame, isExecuting: false, previewStates: {} }
  await mount()
  const reload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(reload)
  expect(reload.defaultPrevented).toBe(false)
})
