import { expect, it } from 'vitest'
import {
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteTransferPlan,
  type FileResource,
  type FileTransferItem
} from '@sozos/contracts'
import { ReviewSummary } from '@/components/steps/review/ReviewSummary'
import { render } from 'vitest-browser-react'
import { page } from 'vitest/browser'

/**
 * What the totals promise before anything is copied.
 *
 * Two numbers have to be right or the review is a guess: how many commits this
 * becomes (because a commit is the unit that can fail on its own) and how much
 * of the space those commits pin is wasted. And a saved import has to count only
 * what is left: a summary that included completed files would promise work that
 * a resume will never do.
 */

const file = (id: string, size: number): FileResource => ({
  id,
  name: id,
  path: `/${id}`,
  size: size as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})

const item = (
  resource: FileResource,
  state = ItemState.Pending
): FileTransferItem => ({
  id: resource.id,
  state,
  retryCount: 0,
  selection: { kind: SelectionKind.File, file: resource }
})

const binding = {
  adapter: 'synthetic',
  deployment: 'https://fixture.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

function plan(items: FileTransferItem[]): ByteTransferPlan {
  return {
    id: 'review',
    items,
    totalSize: items.reduce(
      (sum, entry) => sum + entry.selection.file.size,
      0
    ) as ByteTransferPlan['totalSize'],
    itemCount: items.length,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: binding
  }
}

it('counts the files, their size, and the commits they become', async () => {
  await render(
    <ReviewSummary
      plan={plan([item(file('a', 2_048)), item(file('b', 2_048))])}
      files={[]}
      sourceName="Google Drive"
      destinationName="My Sia app"
      groupedReplacements
    />
  )
  const summary = page.getByRole('region', { name: 'Import summary' })
  const value = (label: string) =>
    summary.getByText(label).element().parentElement?.querySelector('dd')
      ?.textContent
  expect(value('From')).toBe('Google Drive')
  expect(value('To app')).toBe('My Sia app')
  expect(value('Files')).toBe('2')
  expect(value('Total size')).toBe('4 KB')
  // Two small files travel in one block, so they are one commit.
  expect(value('Commits')).toBe('1')
  await expect
    .element(page.getByText(/about 1 block \(40 MB pinned\)/))
    .toBeVisible()
  await expect.element(page.getByText(/of it is unused space/)).toBeVisible()
})

it('forecasts what is left of a saved import, not what already landed', async () => {
  await render(
    <ReviewSummary
      plan={plan([
        item(file('done', 2_048), ItemState.Completed),
        item(file('left', 1_024))
      ])}
      files={[]}
      sourceName="Dropbox"
      destinationName="My Sia app"
      groupedReplacements
    />
  )
  const summary = page.getByRole('region', { name: 'Import summary' })
  const value = (label: string) =>
    summary.getByText(label).element().parentElement?.querySelector('dd')
      ?.textContent
  expect(value('Files')).toBe('1')
  expect(value('Total size')).toBe('1 KB')
  expect(value('Commits')).toBe('1')
})

it('has nothing to commit when every file is done', async () => {
  await render(
    <ReviewSummary
      plan={plan([item(file('done', 2_048), ItemState.Completed)])}
      files={[]}
      sourceName="Dropbox"
      destinationName="My Sia app"
      groupedReplacements
    />
  )
  const summary = page.getByRole('region', { name: 'Import summary' })
  await expect.element(summary.getByText('Commits')).not.toBeInTheDocument()
  await expect.element(summary.getByText('0')).toBeVisible()
})

it('reads the selection before a plan exists', async () => {
  await render(
    <ReviewSummary
      plan={null}
      files={[file('a', 2_048), file('b', 2_048)]}
      sourceName="OneDrive"
      destinationName="Not connected"
      groupedReplacements
    />
  )
  const summary = page.getByRole('region', { name: 'Import summary' })
  const value = (label: string) =>
    summary.getByText(label).element().parentElement?.querySelector('dd')
      ?.textContent
  expect(value('Files')).toBe('2')
  expect(value('Total size')).toBe('4 KB')
  expect(value('To app')).toBe('Not connected')
  await expect.element(summary.getByText('Commits')).not.toBeInTheDocument()
})
