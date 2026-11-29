import { expect, it } from 'vitest'
import { Page, PageColumn } from '@/components/layout/Page'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

it('marks the screen without owning its heading, so a test can name it either way', async () => {
  const { container } = await render(
    <Page aria-labelledby="welcome-title">
      <h1 id="welcome-title">A heading</h1>
    </Page>
  )
  const landmark = container.querySelector('[data-slot="screen"]')
  expect(landmark?.tagName).toBe('SECTION')
  // The landmark is only useful if it still reaches the name it was given.
  expect(landmark?.getAttribute('aria-labelledby')).toBe('welcome-title')
  await expect
    .element(page.getByRole('heading', { name: 'A heading' }))
    .toBeVisible()
})

it('keeps the column inside the width it was asked for', async () => {
  const { container } = await render(
    <>
      <PageColumn width="narrow" data-testid="narrow" />
      <PageColumn data-testid="medium" />
      <PageColumn width="wide" data-testid="wide" />
    </>
  )
  expect(
    container.querySelector('[data-testid="narrow"]')?.className
  ).toContain('max-w-narrow')
  expect(
    container.querySelector('[data-testid="medium"]')?.className
  ).toContain('max-w-medium')
  expect(container.querySelector('[data-testid="wide"]')?.className).toContain(
    'max-w-wide'
  )
})
