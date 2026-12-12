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

function picked(relative: string, bytes = 'hello') {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const file = new File([bytes], name)
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

function dropOn(target: Element, files: File[]) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { items: [], files } })
  target.dispatchEvent(event)
}

function zone(): Element {
  return document.querySelector('[data-testid="pick-source"]')!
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
  await expect
    .element(page.getByRole('button', { name: request.label }))
    .toBeVisible()
})

it('hands a dropped file over as a tree the driver reads', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource request={request} onPicked={onPicked} onCancel={vi.fn()} />
  )
  dropOn(zone(), [picked('Photos/a.txt')])
  await page.getByRole('button', { name: 'Copy this file' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()]).toEqual([
    '/Photos/a.txt'
  ])
})

it('adds a second pick to the first, and copies both when asked', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      pick={async () => [picked('Photos/2024/b.txt')]}
    />
  )
  dropOn(zone(), [picked('Photos/a.txt')])
  await vi.waitFor(() => expect(page.getByText('1 file ready')).toBeTruthy())
  await page.getByRole('button', { name: 'Choose files' }).click()
  await vi.waitFor(() => expect(page.getByText('2 files ready')).toBeTruthy())
  await page.getByRole('button', { name: 'Copy these 2 files' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()].sort()).toEqual([
    '/Photos/2024/b.txt',
    '/Photos/a.txt'
  ])
})

it('refuses a drop that carried nothing, instead of connecting an empty drive', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource request={request} onPicked={onPicked} onCancel={vi.fn()} />
  )
  dropOn(zone(), [])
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
  await page.getByRole('button', { name: 'Choose files' }).click()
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
  await page.getByRole('button', { name: 'Choose files' }).click()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(page.getByRole('alert').elements()).toHaveLength(0)
  expect(onPicked).not.toHaveBeenCalled()
})

it('names a path two picks both claim, and keeps the one it had', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      pick={async () => [picked('Photos/a.txt', 'different')]}
    />
  )
  dropOn(zone(), [picked('Photos/a.txt', 'hello')])
  await expect
    .element(page.getByRole('button', { name: 'Copy this file' }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Choose files' }).click()
  await expect.element(page.getByRole('alert')).toBeVisible()
  await expect.element(page.getByText('1 file ready')).toBeVisible()
  await page.getByRole('button', { name: 'Copy this file' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()]).toEqual([
    '/Photos/a.txt'
  ])
  expect(onPicked.mock.calls[0]![0].files.get('/Photos/a.txt')?.size).toBe(5)
})

it('keeps both of two picks made before the screen could redraw', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource request={request} onPicked={onPicked} onCancel={vi.fn()} />
  )
  // Two drops in one task: nothing has re-rendered between them, so each add reads
  // whatever the control held when the first one started.
  dropOn(zone(), [picked('Photos/a.txt')])
  dropOn(zone(), [picked('Photos/b.txt')])
  await expect.element(page.getByText('2 files ready')).toBeVisible()
  await page.getByRole('button', { name: 'Copy these 2 files' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()].sort()).toEqual([
    '/Photos/a.txt',
    '/Photos/b.txt'
  ])
})
