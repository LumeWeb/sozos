import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { PickSource } from '@/components/steps/source/PickSource'
import type { PickRequest } from '@sozos/cloud'

const request: PickRequest = {
  targets: 'both',
  multiple: true,
  label: 'Choose files or a folder',
  description: 'The files stay on this computer until they are copied.'
}

it('offers the picks the drive declared, and says what a pick does', async () => {
  await render(
    <PickSource request={request} onPicked={vi.fn()} onCancel={vi.fn()} />
  )
  await expect
    .element(page.getByRole('button', { name: 'Choose files' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Choose a folder' }))
    .toBeVisible()
  await expect.element(page.getByText(request.description)).toBeVisible()
})

it('offers only the folders a drive that asked for folders can take', async () => {
  await render(
    <PickSource
      request={{ ...request, targets: 'folders' }}
      onPicked={vi.fn()}
      onCancel={vi.fn()}
    />
  )
  expect(
    page.getByRole('button', { name: 'Choose files' }).elements()
  ).toHaveLength(0)
  // A drive that declared one target names its own button; the app adds no words
  // it did not ask for.
  await expect
    .element(page.getByRole('button', { name: request.label }))
    .toBeVisible()
})

it('hands a dropped file over as a tree the driver reads', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource request={request} onPicked={onPicked} onCancel={vi.fn()} />
  )
  const file = new File(['hello'], 'a.txt')
  Object.defineProperty(file, 'webkitRelativePath', { value: 'Photos/a.txt' })
  const zone = document.querySelector('[data-testid="pick-source"]')!
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files: [file] }
  })
  zone.dispatchEvent(event)
  await vi.waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1))
  expect([...onPicked.mock.calls[0]![0].files.keys()]).toEqual([
    '/Photos/a.txt'
  ])
})

it('refuses a drop that carried nothing, instead of connecting an empty drive', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource request={request} onPicked={onPicked} onCancel={vi.fn()} />
  )
  const zone = document.querySelector('[data-testid="pick-source"]')!
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: { items: [], files: [] }
  })
  zone.dispatchEvent(event)
  await expect.element(page.getByRole('alert')).toBeVisible()
  expect(onPicked).not.toHaveBeenCalled()
})

it('says so when a picked folder held nothing', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      pick={async () => []}
    />
  )
  ;(document.querySelectorAll('button')[0] as HTMLButtonElement).click()
  await expect.element(page.getByRole('alert')).toBeVisible()
  expect(onPicked).not.toHaveBeenCalled()
})

it('says nothing when the picker was dismissed', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      pick={async () => null}
    />
  )
  ;(document.querySelectorAll('button')[0] as HTMLButtonElement).click()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(page.getByRole('alert').elements()).toHaveLength(0)
  expect(onPicked).not.toHaveBeenCalled()
})
