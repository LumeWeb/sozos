import { expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { ThemeProvider } from '@/context/ThemeProvider'
import App from '@/App'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

const tagline = 'Copy files from your cloud drive to Sia.'

async function mount(path: string) {
  // `main.tsx` mounts the provider around the router; a test that renders the app
  // has to give it the same parent, or a screen has no theme to read.
  return await render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </ThemeProvider>
  )
}

it('renders the page frame on the root path', async () => {
  const { container } = await mount('/')
  await expect
    .element(page.getByRole('heading', { name: 'Sozos' }))
    .toBeVisible()
  await expect.element(page.getByText(tagline)).toBeVisible()
  expect(container.querySelector('[data-slot="screen"]')).toBeTruthy()
})

// A catch-all rather than a 404: the built app is served as one static file, so an
// address it does not recognise still has to reach a page.
it('answers an address that names no screen', async () => {
  await mount('/not-a-screen')
  await expect.element(page.getByText(tagline)).toBeVisible()
})
