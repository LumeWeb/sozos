import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { afterEach, expect, it, vi } from 'vitest'
import { AppErrorBoundary } from '@/components/AppErrorBoundary'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

function Explodes(): never {
  throw new Error('gdrivePlugin requires a clientId in config')
}

it('shows a page where the screen was, instead of a blank one', async () => {
  // React reports the caught render error itself; the assertion is about what a
  // person sees, so the report is not what this test is looking for.
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  await render(
    <AppErrorBoundary>
      <Explodes />
    </AppErrorBoundary>
  )
  await expect
    .element(
      page.getByRole('heading', { name: /something broke on this screen/i })
    )
    .toBeVisible()
  await expect
    .element(page.getByText(/gdrivePlugin requires a clientId in config/))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: /reload/i }))
    .toBeVisible()
  reported.mockRestore()
})

it('leaves a way back to the start of the wizard, which cannot have broken', async () => {
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  await render(
    <AppErrorBoundary>
      <Explodes />
    </AppErrorBoundary>
  )
  const back = page.getByRole('link', { name: /start again/i }).element()
  expect(back.getAttribute('href')).toBe('#/')
  reported.mockRestore()
})

it('brings the screen back when the way back is taken', async () => {
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  // The screen stops failing before the click, so what the assertion sees is the
  // boundary rendering its children again rather than the router answering.
  let failing = true
  function Screen() {
    if (failing) throw new Error('the screen broke')
    return <p>the start of the wizard</p>
  }
  await render(
    <AppErrorBoundary>
      <Screen />
    </AppErrorBoundary>
  )
  await expect
    .element(page.getByRole('heading', { name: /something broke/i }))
    .toBeVisible()

  failing = false
  await page.getByRole('link', { name: /start again/i }).click()

  await expect.element(page.getByText('the start of the wizard')).toBeVisible()
  await expect
    .poll(() => page.getByRole('heading', { name: /something broke/i }).query())
    .toBeNull()
  reported.mockRestore()
})

afterEach(() => {
  resetSync()
})

it('records the render that threw, which is the one failure the console loses', async () => {
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  const records: LogRecord[] = []
  configureSync({
    sinks: { collect: (record: LogRecord) => records.push(record) },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['collect'] }
    ]
  })
  await render(
    <AppErrorBoundary>
      <Explodes />
    </AppErrorBoundary>
  )
  await expect
    .element(page.getByRole('heading', { name: /something broke/i }))
    .toBeVisible()

  const fired = records.filter(
    (record) => record.category.join('.') === 'sozos.app.ui'
  )
  expect(fired).toHaveLength(1)
  expect(fired[0]?.level).toBe('error')
  expect(String(fired[0]?.message.join(''))).toContain(
    'gdrivePlugin requires a clientId in config'
  )
  expect(fired[0]?.properties).toMatchObject({
    component: expect.stringContaining('Explodes')
  })
  reported.mockRestore()
})
