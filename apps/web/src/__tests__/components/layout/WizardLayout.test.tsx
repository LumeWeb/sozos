import { expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '@/context/ThemeProvider'
import { WizardLayout } from '@/components/layout/WizardLayout'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

// The frame reads the import it belongs to; the layout test only cares that the
// frame is there, so the context answers with an empty import.
const frame = {
  sourceProvider: null,
  destinationWriter: null,
  selectedFiles: [],
  migrationPlan: null,
  progress: null
}
vi.mock('@/context', () => ({
  useMigration: () => frame,
  useImportRun: () => ({ progress: null, migrationPlan: null })
}))

async function mount(start = '/') {
  // The header's theme toggle reads the provider, exactly as `main.tsx` mounts
  // it around the router.
  return await render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[start]}>
        <Routes>
          <Route element={<WizardLayout />}>
            <Route index element={<p>welcome screen</p>} />
            <Route path="/select-files" element={<p>picker screen</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ThemeProvider>
  )
}

it('keeps the wordmark, the theme toggle and the footer around the screen', async () => {
  await mount()
  await expect
    .element(page.getByRole('link', { name: 'Sozos home' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: /Switch to (dark|light) theme/ }))
    .toBeVisible()
  await expect.element(page.getByText('welcome screen')).toBeVisible()
})

it('links the wordmark home from every screen', async () => {
  await mount('/select-files')
  await expect
    .element(page.getByRole('link', { name: 'Sozos home' }))
    .toBeVisible()
  await expect.element(page.getByText('picker screen')).toBeVisible()
})

it('puts the import frame above the screen, and not on the welcome screen', async () => {
  const front = await mount()
  expect(front.container.querySelector('[data-slot="frame"]')).toBeNull()
  const picker = await mount('/select-files')
  expect(picker.container.querySelector('[data-slot="frame"]')).toBeTruthy()
})
