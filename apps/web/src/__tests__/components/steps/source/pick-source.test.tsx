import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'
import { PickSource } from '@/components/steps/source/PickSource'
import { PickReadState, type PickRead } from '@/lib/pick-selection'
import type { DroppedData, Reading } from '@/lib/local-pick'
import { SignInDialog } from '@/components/steps/source/SignInDialog'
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
  // Composed the way the connect screen composes it: the drive's sentence is the
  // dialog's, and the control is what the dialog holds.
  await render(
    <SignInDialog
      open
      onClose={vi.fn()}
      title={request.label}
      description={request.description}
    >
      <PickSource request={request} onPicked={vi.fn()} onCancel={vi.fn()} />
    </SignInDialog>
  )
  await expect.element(page.getByText(request.description)).toBeVisible()
  await expect
    .element(page.getByText('Drag and drop files and folders'))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Choose files' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Choose a folder' }))
    .toBeVisible()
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
  await page.getByRole('button', { name: 'Copy 1 file' }).click()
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
      pick={async () => [picked('Archive/b.txt')]}
    />
  )
  dropOn(zone(), [picked('Photos/a.txt')])
  await expect.element(page.getByText('Photos')).toBeVisible()
  await page.getByRole('button', { name: 'Choose files' }).click()
  await expect.element(page.getByText('Archive')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Copy 2 files' }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Copy 2 files' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()].sort()).toEqual([
    '/Archive/b.txt',
    '/Photos/a.txt'
  ])
})

it('lists one row per picked entry, counting the files inside it', async () => {
  await render(
    <PickSource request={request} onPicked={vi.fn()} onCancel={vi.fn()} />
  )
  dropOn(zone(), [picked('Photos/a.txt'), picked('Photos/2024/b.txt', 'bb')])
  await expect.element(page.getByText('Photos')).toBeVisible()
  await expect.element(page.getByText('2 files')).toBeVisible()
  // One folder was dropped, so one row is what can be undone.
  expect(
    page.getByRole('button', { name: 'Remove Photos' }).elements()
  ).toHaveLength(1)
})

it('takes one picked entry back out and keeps the rest', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      pick={async () => [picked('Archive/b.txt')]}
    />
  )
  dropOn(zone(), [picked('Photos/a.txt')])
  await page.getByRole('button', { name: 'Choose files' }).click()
  await expect.element(page.getByText('Archive')).toBeVisible()
  await page.getByRole('button', { name: 'Remove Archive' }).click()
  expect(page.getByText('Archive').elements()).toHaveLength(0)
  await page.getByRole('button', { name: 'Copy 1 file' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()]).toEqual([
    '/Photos/a.txt'
  ])
})

it('says nothing is chosen yet, and cannot copy nothing', async () => {
  await render(
    <PickSource request={request} onPicked={vi.fn()} onCancel={vi.fn()} />
  )
  await expect.element(page.getByText('Nothing chosen yet.')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Copy 0 files' }))
    .toBeDisabled()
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
    .element(page.getByRole('button', { name: 'Copy 1 file' }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Choose files' }).click()
  await expect.element(page.getByRole('alert')).toBeVisible()
  await expect.element(page.getByText('1 file')).toBeVisible()
  await page.getByRole('button', { name: 'Copy 1 file' }).click()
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
  await expect.element(page.getByText('2 files')).toBeVisible()
  await page.getByRole('button', { name: 'Copy 2 files' }).click()
  expect([...onPicked.mock.calls[0]![0].files.keys()].sort()).toEqual([
    '/Photos/a.txt',
    '/Photos/b.txt'
  ])
})

it('shows one row for a name two picks share, and removes all of it', async () => {
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      pick={async () => [picked('Photos/2024/b.txt', 'bb')]}
    />
  )
  dropOn(zone(), [picked('Photos/a.txt')])
  await page.getByRole('button', { name: 'Choose files' }).click()
  // Both picks sit under one top-level name, so the list has one line for it and
  // Remove takes everything under that name rather than half of it.
  await expect.element(page.getByText('2 files')).toBeVisible()
  expect(
    page.getByRole('button', { name: 'Remove Photos' }).elements()
  ).toHaveLength(1)
  await page.getByRole('button', { name: 'Remove Photos' }).click()
  await expect.element(page.getByText('Nothing chosen yet.')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Copy 0 files' }))
    .toBeDisabled()
  expect(onPicked).not.toHaveBeenCalled()
})

it('shows how far a large drop has read, and stops when told to', async () => {
  let stopped: AbortSignal | undefined
  const reading = (_data: DroppedData, follow: Reading): Promise<PickRead> => {
    stopped = follow.signal
    follow.onProgress?.(1_200)
    return new Promise((resolve) => {
      follow.signal?.addEventListener('abort', () =>
        resolve({ at: PickReadState.Empty, problem: 'Reading stopped.' })
      )
    })
  }
  await render(
    <PickSource
      request={request}
      onPicked={vi.fn()}
      onCancel={vi.fn()}
      readDrop={reading}
    />
  )
  dropOn(zone(), [picked('Big/a.txt')])
  // A folder large enough to take a while says so while it reads, rather than
  // looking like a page that did nothing.
  await expect.element(page.getByText('Reading… 1,200 files')).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  expect(stopped?.aborted).toBe(true)
  await expect.element(page.getByText('Reading stopped.')).toBeVisible()
  await expect
    .element(page.getByText('Reading… 1,200 files'))
    .not.toBeInTheDocument()
})

it('says a reading has started before it has read anything', async () => {
  const reading = (_data: DroppedData, follow: Reading): Promise<PickRead> =>
    new Promise((resolve) => {
      follow.signal?.addEventListener('abort', () =>
        resolve({ at: PickReadState.Empty, problem: 'Reading stopped.' })
      )
    })
  await render(
    <PickSource
      request={request}
      onPicked={vi.fn()}
      onCancel={vi.fn()}
      readDrop={reading}
    />
  )
  dropOn(zone(), [picked('Slow/a.txt')])
  // A folder takes a moment before its first file is counted, and a dialog that says
  // nothing for that moment looks like a press that did not land.
  await expect.element(page.getByText('Reading… 0 files')).toBeVisible()
})

it('ignores a drop that arrives while a reading is still running', async () => {
  const reads: number[] = []
  const reading = (_data: DroppedData, follow: Reading): Promise<PickRead> => {
    reads.push(1)
    follow.onProgress?.(5)
    return new Promise((resolve) => {
      follow.signal?.addEventListener('abort', () =>
        resolve({ at: PickReadState.Empty, problem: 'Reading stopped.' })
      )
    })
  }
  await render(
    <PickSource
      request={request}
      onPicked={vi.fn()}
      onCancel={vi.fn()}
      readDrop={reading}
    />
  )
  dropOn(zone(), [picked('One/a.txt')])
  await expect.element(page.getByText('Reading… 5 files')).toBeVisible()
  dropOn(zone(), [picked('Two/b.txt')])
  // A second read would replace the one Stop can reach, and the first would go on
  // reading with nothing able to end it.
  expect(reads).toHaveLength(1)
  await expect.element(page.getByText('Reading… 5 files')).toBeVisible()
})

it('will not copy a reading it is still taking', async () => {
  const reading = (_data: DroppedData, follow: Reading): Promise<PickRead> => {
    follow.onProgress?.(2)
    return new Promise((resolve) => {
      follow.signal?.addEventListener('abort', () =>
        resolve({ at: PickReadState.Empty, problem: 'Reading stopped.' })
      )
    })
  }
  const onPicked = vi.fn()
  await render(
    <PickSource
      request={request}
      onPicked={onPicked}
      onCancel={vi.fn()}
      readDrop={reading}
    />
  )
  dropOn(zone(), [picked('Big/a.txt')])
  await expect.element(page.getByText('Reading… 2 files')).toBeVisible()
  const copy = page.getByRole('button', { name: /^Copy/ }).element()
  // Copying while a folder is still being read sends the half that arrived, and the
  // rest is lost with nothing on screen to say so.
  expect((copy as HTMLButtonElement).disabled).toBe(true)
})
