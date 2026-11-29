import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { AccountMode } from '@/target-registry'
import { RecoveryStep } from '@/components/steps/destination/RecoveryStep'

/**
 * The acknowledgement that stands between a new account and its approval.
 *
 * The words are made by a round trip to the provider, and the panel is on screen
 * before they arrive. A tick that could be given to words nobody has seen would let
 * "Request approval" open the moment they landed.
 */

const words = 'one two three four five six seven eight nine ten eleven twelve'

function mount(generatedWords: string, savedWords = false) {
  const setSavedWords = vi.fn()
  const requestApproval = vi.fn()
  return render(
    <RecoveryStep
      connection={{
        mode: AccountMode.Create,
        generatedWords,
        copyStatus: null,
        savedWords,
        setSavedWords,
        copyRecoveryWords: vi.fn(async () => {}),
        requestApproval: vi.fn(async () => {
          requestApproval()
        }),
        cancelConnection: vi.fn(async () => {})
      }}
    />
  )
}

it('will not take the acknowledgement before the words are here', async () => {
  await mount('')
  const acknowledgement = page.getByRole('checkbox', {
    name: 'I saved these recovery words'
  })
  await expect.element(acknowledgement).toBeDisabled()
  await expect
    .element(page.getByRole('button', { name: 'Request approval' }))
    .toBeDisabled()
})

it('takes it once the words are on screen', async () => {
  await mount(words)
  await expect
    .element(
      page.getByRole('checkbox', { name: 'I saved these recovery words' })
    )
    .toBeEnabled()
})
