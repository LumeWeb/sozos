import { expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { ThemeProvider } from '@/context/ThemeProvider'
import App from '@/App'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

const frontDoor = 'Copy files from your cloud drive to Sia.'
const setup = 'Set up your import.'

async function mount(path: string) {
  // `main.tsx` mounts the provider around the router; a test that renders the
  // app has to give it the same parent, or the header has no theme to read.
  return await render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </ThemeProvider>
  )
}

it('puts the welcome screen on the root path, inside the shell', async () => {
  const { container } = await mount('/')
  await expect
    .element(page.getByRole('heading', { name: frontDoor }))
    .toBeVisible()
  expect(container.querySelector('header')).toBeTruthy()
})

it('renders the setup screen where both connections are made', async () => {
  const { container } = await mount('/connect')
  await expect.element(page.getByRole('heading', { name: setup })).toBeVisible()
  expect(container.querySelector('header')).toBeTruthy()
})

// Both setup URLs are the one screen now, so a bookmark from either lands on the
// pair of cards.
it.each(['/connect-source', '/connect-destination'])(
  'folds the old setup path %s into the setup screen',
  async (path) => {
    await mount(path)
    await expect
      .element(page.getByRole('heading', { name: setup }))
      .toBeVisible()
  }
)

// A wizard URL names a screen that needs a session. With nothing connected each
// of these answers with the welcome screen: the permission comes from the
// route machine, and this is the wiring that asks it.
it.each(['/select-files', '/review', '/transfer'])(
  'sends the wizard URL %s home while nothing is connected',
  async (path) => {
    const { container } = await mount(path)
    await expect
      .element(page.getByRole('heading', { name: frontDoor }))
      .toBeVisible()
    expect(container.querySelector('header')).toBeTruthy()
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
  }
)

// The saved-import list holds the records this browser still has, so it answers
// whether anything is connected.
it('renders the saved imports screen', async () => {
  await mount('/saved-imports')
  await expect
    .element(page.getByRole('heading', { name: 'Saved imports' }))
    .toBeVisible()
})

it('sends an address that names nothing home', async () => {
  await mount('/not-a-screen')
  await expect
    .element(page.getByRole('heading', { name: frontDoor }))
    .toBeVisible()
})
