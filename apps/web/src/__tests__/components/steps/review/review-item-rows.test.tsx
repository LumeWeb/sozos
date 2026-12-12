import { expect, it } from 'vitest'
import {
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteTransferPlan,
  type FileResource,
  type FileTransferItem,
  NOT_COMMITTED,
  OUTCOME
} from '@sozos/contracts'
import { ReviewItemRows } from '@/components/steps/review/ReviewItemRows'
import { ROWS_PER_PAGE } from '@/components/steps/review/review-rows'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * What a row has to say about one file.
 *
 * The name it will land under, the folder it lands in, and, for a saved import,
 * what happened to it last time. "Needs checking" is the row that keeps a
 * resume safe: it is neither done nor waiting, and nobody may retry it without
 * being told. The list also has to stay readable when there are hundreds of
 * files, so the list pages.
 */

const file = (path: string, size = 2_048): FileResource => ({
  id: path,
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  size: size as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})

const item = (
  resource: FileResource,
  state: FileTransferItem['state'] = ItemState.Pending,
  extra: Partial<FileTransferItem> = {}
): FileTransferItem => ({
  id: resource.id,
  state,
  retryCount: 0,
  selection: { kind: SelectionKind.File, file: resource },
  ...extra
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
    totalSize: 0 as ByteTransferPlan['totalSize'],
    itemCount: items.length,
    createdAt: 1,
    updatedAt: 1,
    mechanism: PlanMechanism.Bytes,
    placement: Placement.PreservePath,
    source: binding,
    destination: binding
  }
}

it('groups the files by the folder they land in', async () => {
  await render(
    <ReviewItemRows
      plan={null}
      files={[file('/notes/a'), file('/notes/b'), file('/top')]}
    />
  )
  const notes = page.getByRole('region', { name: 'Files in /notes' })
  await expect.element(notes.getByText('a')).toBeVisible()
  await expect.element(notes.getByText('b')).toBeVisible()
  await expect
    .element(page.getByRole('region', { name: 'Files in /' }).getByText('top'))
    .toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: 'Selected files (3)' }))
    .toBeVisible()
})

it('says what happened to each row of a saved import', async () => {
  const done = file('/done')
  const skipped = file('/skipped')
  const uncertain = file('/uncertain')
  const left = file('/left')
  await render(
    <ReviewItemRows
      plan={plan([
        item(done, ItemState.Completed),
        item(skipped, ItemState.Skipped, {
          outcome: {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.collisionSkipped
          }
        }),
        item(uncertain, ItemState.Failed, { attemptId: 'attempt' }),
        item(left)
      ])}
      files={[done, skipped, uncertain, left]}
    />
  )
  const row = (path: string) =>
    page
      .getByLabelText(path)
      .element()
      .querySelector('[data-slot="review-state"]')?.textContent
  expect(row('/done')).toBe('Completed')
  expect(row('/skipped')).toBe('Skipped (no write)')
  expect(row('/uncertain')).toBe('A copy needs checking')
  expect(row('/left')).toBe('Pending review')
})

it('puts the files that still need an answer first', async () => {
  const done = file('/done')
  const left = file('/left')
  await render(
    <ReviewItemRows
      plan={plan([item(done, ItemState.Completed), item(left)])}
      files={[done, left]}
    />
  )
  expect(
    page.getByLabelText(/^\//).all()[0]?.element().getAttribute('aria-label')
  ).toBe('/left')
})

it('reads pending, then uncertain, then skipped, then done', async () => {
  // The order is one list, and this is that list: a row nobody can vouch for
  // outranks one that was skipped on purpose, which outranks one that is done.
  const done = file('/done')
  const skipped = file('/skipped')
  const uncertain = file('/uncertain')
  const left = file('/left')
  await render(
    <ReviewItemRows
      plan={plan([
        item(done, ItemState.Completed),
        item(skipped, ItemState.Skipped, {
          outcome: {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.collisionSkipped
          }
        }),
        item(uncertain, ItemState.Failed, { attemptId: 'attempt' }),
        item(left)
      ])}
      // Wrong order: the sort has to be what fixes it.
      files={[done, skipped, uncertain, left]}
    />
  )
  expect(
    page
      .getByLabelText(/^\//)
      .all()
      .map((row) => row.element().getAttribute('aria-label'))
  ).toEqual(['/left', '/uncertain', '/skipped', '/done'])
})

it('pages a long list rather than hiding its length', async () => {
  const files = Array.from({ length: ROWS_PER_PAGE + 1 }, (_, index) =>
    file(`/batch/${index}`)
  )
  await render(<ReviewItemRows plan={null} files={files} />)
  expect(page.getByLabelText(/^\/batch\//).all()).toHaveLength(ROWS_PER_PAGE)
  await expect
    .element(page.getByText(`Page 1 of 2 · ${files.length} selected files`))
    .toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Next files' }))
  expect(page.getByLabelText(/^\/batch\//).all()).toHaveLength(1)
  expect(
    (
      page
        .getByRole('button', { name: 'Next files' })
        .element() as HTMLButtonElement
    ).disabled
  ).toBe(true)
})

it('says a review with nothing in it has nothing in it', async () => {
  await render(<ReviewItemRows plan={null} files={[]} />)
  await expect.element(page.getByText('No files selected yet.')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Next files' }))
    .not.toBeInTheDocument()
})
