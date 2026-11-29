import { expect, it } from 'vitest'
import {
  ItemState,
  Placement,
  PlanMechanism,
  SelectionKind,
  type ByteTransferPlan,
  type FileTransferItem,
  type TransferProgress
} from '@sozos/contracts'
import { RunFileList } from '@/components/steps/transfer/RunFileList'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * Every planned file is on screen from the first render, and a copying file
 * carries its own bar: the read stops at 99, because only the destination confirms
 * the copy. Waiting files are listed as waiting: a
 * list that only showed what is moving would hide the files a paused import
 * still owes.
 */

const binding = {
  adapter: 'synthetic',
  deployment: 'https://fixture.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

const file = (id: string, size: number): FileTransferItem => ({
  id,
  state: ItemState.InProgress,
  retryCount: 0,
  selection: {
    kind: SelectionKind.File,
    file: {
      id,
      name: id,
      path: `/${id}`,
      size: size as FileTransferItem['selection']['file']['size'],
      modifiedTime: 1,
      mimeType: 'text/plain',
      parentId: 'root'
    }
  }
})

const plan = (items: FileTransferItem[]): ByteTransferPlan => ({
  id: 'reviewed',
  items,
  itemCount: items.length,
  totalSize: items.reduce(
    (sum, item) => sum + item.selection.file.size,
    0
  ) as ByteTransferPlan['totalSize'],
  createdAt: 1,
  updatedAt: 1,
  mechanism: PlanMechanism.Bytes,
  placement: Placement.PreservePath,
  source: binding,
  destination: binding
})

it('swaps the bar for the block itself once the destination has the file', async () => {
  const copying = file('copying', 150_000_000)
  const running = plan([copying])
  const progress: TransferProgress = {
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 1,
    totalBytes: 150_000_000,
    bytesTransferred: 0,
    transferRate: 0,
    reading: { copying: 150_000_000 },
    sendingBlocks: [
      {
        parts: 9,
        totalParts: 30,
        bytes: 0,
        totalBytes: 0,
        elapsedMs: 0,
        itemIds: ['copying']
      }
    ]
  }
  await render(
    <RunFileList
      items={running.items}
      isExecuting
      pausing={false}
      progress={progress}
      previewStates={{}}
      slabBytes={40 * 1024 * 1024}
      groupedReplacements
    />
  )
  // The read is over, so its bar is gone: the group's region shows the write as
  // the block's own parts. One subject at a time, and the block is the group's subject: a
  // file that fills a bin by itself is drawn with the box every other group has.
  await expect
    .element(
      page.getByRole('progressbar', {
        name: 'Reading /copying from your drive'
      })
    )
    .not.toBeInTheDocument()
  const field = page.getByRole('progressbar', {
    name: 'Sending the block to Sia'
  })
  expect(field.element().getAttribute('aria-valuenow')).toBe('9')
  expect(field.element().getAttribute('aria-valuemax')).toBe('30')
  expect(field.element().getAttribute('aria-valuetext')).toBe('9 of 30 parts')
  // One cell per part, and nine of the thirty are lit.
  const cells = field
    .element()
    .querySelectorAll('[data-slot="parts-field-cells"] > i')
  expect(cells.length).toBe(30)
  expect(field.element().querySelectorAll('[data-lit]').length).toBe(9)
})

it('gives a copying file its own read bar and still lists the files that wait', async () => {
  const copying = file('copying', 150_000_000)
  const waiting: FileTransferItem = {
    ...file('waiting', 10_000),
    state: ItemState.Pending
  }
  const running = plan([copying, waiting])
  const progress: TransferProgress = {
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 2,
    totalBytes: 150_010_000,
    bytesTransferred: 0,
    transferRate: 0,
    reading: { copying: 60_000_000 }
  }
  await render(
    <RunFileList
      items={running.items}
      isExecuting
      pausing={false}
      progress={progress}
      previewStates={{}}
      slabBytes={40 * 1024 * 1024}
      groupedReplacements
    />
  )

  // The bar measures this file's own read, and it occupies
  // the region the row gives it: an auto-width bar inside a centring row
  // resolves its own track to nothing and reports a read nobody can see.
  const bar = page.getByRole('progressbar', {
    name: 'Reading /copying from your drive'
  })
  expect(bar.element().className).toContain('w-full')
  expect(bar.element().getAttribute('aria-valuenow')).toBe('40')
  await expect
    .element(page.getByText(/57\.2 MB of 143\.1 MB read from your drive/))
    .toBeVisible()
  // Nothing is claimed as confirmed while the read is still running.
  await expect
    .element(page.getByText('Sia confirmed this copy'))
    .not.toBeInTheDocument()
  const waitingRow = page
    .getByText('/waiting')
    .element()
    .closest('[data-slot="run-file"]')!
  await expect
    .element(
      page
        .elementLocator(waitingRow as HTMLElement)
        .getByText('Waiting to import')
    )
    .toBeVisible()
})

it("states a group's blocks inside the group, and no blocks for the run", async () => {
  // A file that fills a bin by itself is still a box, because the box is where
  // a group's blocks are drawn. A 150 MB commit is four slabs: four cells, none
  // of them lit until the destination pins it.
  const copying = file('copying', 150_000_000)
  const running = plan([copying])
  await render(
    <RunFileList
      items={running.items}
      isExecuting
      pausing={false}
      progress={null}
      previewStates={{}}
      slabBytes={40 * 1024 * 1024}
      groupedReplacements
    />
  )
  const group = page
    .getByRole('region', { name: 'Copying now' })
    .element()
    .querySelector('[data-slot="run-group"]')!
  const field = page
    .elementLocator(group as HTMLElement)
    .getByRole('progressbar', {
      name: /^Blocks in (this group|group )/
    })
  expect(field.element().getAttribute('aria-valuemax')).toBe('4')
  expect(field.element().getAttribute('aria-valuenow')).toBe('0')
  // jsdom has no layout, so the width that decides how many cells fit arrives
  // never; what this test pins is the count and where the strip lives, and
  // `BlockField.test.tsx` pins what a measured box draws.
  await expect.element(page.getByText('0 of 4')).toBeVisible()
  // Nothing outside the group measures blocks: the run's own measure is files.
  expect(
    page
      .getByRole('region', { name: 'Files in this import' })
      .getByRole('progressbar', { name: /^Blocks/ })
      .all()
  ).toHaveLength(1)
})
