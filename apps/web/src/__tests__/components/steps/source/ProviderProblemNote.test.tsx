import { expect, it } from 'vitest'
import type { ProviderProblem } from '@/lib/build-provider'
import { ProviderProblemNote } from '@/components/steps/source/ProviderProblemNote'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

// Fixture text, not product copy: this file is about the note showing what it was
// given, and the words it is given are another file's business.
const problem: ProviderProblem = {
  name: 'gdrive',
  label: 'Drive label',
  headline: 'Headline the builder wrote',
  detail: 'Detail the builder wrote'
}

it('shows the problem it was given, as an alert', async () => {
  await render(<ProviderProblemNote problem={problem} />)
  const note = page.getByRole('alert').element()
  expect(note.textContent).toContain('Headline the builder wrote')
  expect(note.textContent).toContain('Detail the builder wrote')
})

// The build knows which drives it is configured for, and that says nothing about
// whether any of them works: an id can be present and the sign-in still fail at
// the provider, at the network, or at the destination. A note about one drive
// therefore says nothing about the others.
it('promises nothing about the drives it did not check', async () => {
  await render(<ProviderProblemNote problem={problem} />)
  const note = page.getByRole('alert').element().textContent ?? ''
  expect(note).not.toMatch(/still work/i)
  expect(note).not.toMatch(/other drives/i)
})
