import { useState } from 'react'
import { act } from '@/__tests__/test-utils/act'
import { expect, it, vi } from 'vitest'
import {
  Decision,
  ItemState,
  PlanMechanism,
  Placement,
  SelectionKind,
  type ByteTransferPlan,
  type FileResource,
  type FileTransferItem,
  type FileWriter
} from '@sozos/contracts'
import type { TransferCoordinator } from '@sozos/transfer'
import { DecisionControls } from '@/components/steps/review/DecisionControls'
import { DecisionList } from '@/components/steps/review/DecisionList'
import {
  useReviewChoices,
  type ReviewChoices
} from '@/components/steps/review/review-choices'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * What a decision control may offer, and what it may save.
 *
 * A destination decides which answers exist: one that cannot replace a file is
 * not offered "Replace". And the answer that is saved is the whole answer: a
 * skip is stored as the complete list of skips, because the coordinator reads a
 * review as a whole. Nothing here writes a file; every press
 * ends in a plan.
 */

const file = (path: string): FileResource => ({
  id: path,
  name: path.slice(1),
  path,
  size: 2_048 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})

const item = (path: string): FileTransferItem => ({
  id: path,
  state: ItemState.Pending,
  retryCount: 0,
  selection: { kind: SelectionKind.File, file: file(path) }
})

const binding = {
  adapter: 'synthetic',
  deployment: 'https://fixture.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

function plan(paths: string[]): ByteTransferPlan {
  const items = paths.map(item)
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

function choices(overrides: Partial<ReviewChoices> = {}): ReviewChoices {
  return {
    unresolved: [],
    skipped: [],
    replaced: [],
    versioned: [],
    stale: [],
    capabilities: { replace: true, version: true },
    activity: null,
    busy: false,
    result: null,
    decisionFor: () => Decision.None,
    choose: vi.fn(async () => {}),
    chooseAll: vi.fn(async () => {}),
    ...overrides
  }
}

it('offers only the answers the destination can carry out', async () => {
  const { rerender } = await render(
    <DecisionControls path="/a" choices={choices()} />
  )
  await expect
    .element(page.getByRole('button', { name: 'Skip file' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Replace file' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Add as another version' }))
    .toBeVisible()

  await rerender(
    <DecisionControls
      path="/a"
      choices={choices({ capabilities: { replace: false, version: false } })}
    />
  )
  await expect
    .element(page.getByRole('button', { name: 'Skip file' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Replace file' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Add as another version' }))
    .not.toBeInTheDocument()
})

it('turns a saved answer into the way back out of it', async () => {
  const choose = vi.fn(async () => {})
  await render(
    <DecisionControls
      path="/a"
      choices={choices({
        skipped: ['/a'],
        decisionFor: () => Decision.Skip,
        choose
      })}
    />
  )
  await expect
    .element(page.getByRole('button', { name: 'Skip file' }))
    .not.toBeInTheDocument()
  await userEvent.click(page.getByRole('button', { name: 'Undo skip' }))
  expect(choose).toHaveBeenCalledWith('/a', Decision.None)
})

it('asks before it answers every conflict with replace', async () => {
  const chooseAll = vi.fn(async () => {})
  await render(
    <DecisionList
      choices={choices({
        unresolved: ['/a', '/b'],
        chooseAll
      })}
      existingCount={2}
      unobstructedCount={0}
      paused={false}
    />
  )
  await userEvent.click(page.getByRole('button', { name: 'Replace all (2)' }))
  // The answer decides somebody's files and the write cannot be undone, so asking
  // first keeps it a choice.
  const dialog = page.getByRole('dialog', { name: 'Replace 2 files?' })
  await expect.element(dialog).toBeVisible()
  expect(chooseAll).not.toHaveBeenCalled()
  await userEvent.click(dialog.getByRole('button', { name: 'Set to replace' }))
  expect(chooseAll).toHaveBeenCalledWith(Decision.Replace)
})

it('leaves every conflict as it was when the replace question is declined', async () => {
  const chooseAll = vi.fn(async () => {})
  await render(
    <DecisionList
      choices={choices({ unresolved: ['/a', '/b'], chooseAll })}
      existingCount={2}
      unobstructedCount={0}
      paused={false}
    />
  )
  await userEvent.click(page.getByRole('button', { name: 'Replace all (2)' }))
  const dialog = page.getByRole('dialog', { name: 'Replace 2 files?' })
  await userEvent.click(dialog.getByRole('button', { name: 'Not now' }))
  expect(chooseAll).not.toHaveBeenCalled()
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
})

it('says what is still undecided, and will not let that pass', async () => {
  await render(
    <DecisionList
      choices={choices({
        unresolved: ['/a', '/b'],
        skipped: ['/c'],
        decisionFor: () => Decision.Skip
      })}
      existingCount={3}
      unobstructedCount={1}
      paused={false}
    />
  )
  await expect.element(page.getByText('2 to resolve')).toBeVisible()
  await expect.element(page.getByText('1 skipped')).toBeVisible()
  await expect
    .element(page.getByText('1 with no matching location found'))
    .toBeVisible()
  expect(page.getByRole('alert').element().textContent).toContain(
    'Resolve the remaining conflicts before importing'
  )
  await expect
    .element(page.getByRole('button', { name: 'Skip all 2 conflicts' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Replace all (2)' }))
    .toBeVisible()
})

it('warns that a reviewed replacement no longer matches the destination', async () => {
  await render(
    <DecisionList
      choices={choices({ replaced: ['/gone'], stale: ['/gone'] })}
      existingCount={0}
      unobstructedCount={0}
      paused
    />
  )
  expect(page.getByRole('alert').element().textContent).toContain(
    'wasn’t found in this check'
  )
  await expect.element(page.getByText(/Choices are paused/)).toBeVisible()
})

it('saves the whole list of skips, not just the pressed path', async () => {
  const coordinator = {
    setCollisionSkips: vi.fn(async (input: ByteTransferPlan) => input),
    setCollisionOverwrites: vi.fn(async (input: ByteTransferPlan) => input),
    setCollisionVersionAdds: vi.fn(async (input: ByteTransferPlan) => input)
  }
  const onPlan = vi.fn()
  let hook!: ReviewChoices

  function Harness() {
    // The plan the hook saved is the plan it is handed back: that is how a
    // second choice sees the first one.
    const [current, setCurrent] = useState(() => plan(['/a', '/b']))
    hook = useReviewChoices({
      plan: current,
      coordinator: coordinator as unknown as TransferCoordinator,
      writer: null,
      observed: [],
      onPlan: (next) => {
        onPlan(next)
        setCurrent(next)
      }
    })
    return null
  }
  await render(<Harness />)

  await act(async () => {
    await hook.choose('/a', Decision.Skip)
  })
  expect(coordinator.setCollisionSkips).toHaveBeenLastCalledWith(
    expect.anything(),
    ['/a']
  )
  // Undo sends the list without the path: the coordinator is told the whole
  // answer, never asked to infer one.
  await act(async () => {
    await hook.choose('/a', Decision.None)
  })
  expect(coordinator.setCollisionSkips).toHaveBeenLastCalledWith(
    expect.anything(),
    []
  )
  expect(onPlan).toHaveBeenCalledTimes(2)
  expect(hook.result?.message).toContain('Nothing was copied.')
})

it('refuses to replace a file the destination check never saw', async () => {
  const coordinator = {
    setCollisionSkips: vi.fn(async (input: ByteTransferPlan) => input),
    setCollisionOverwrites: vi.fn(async (input: ByteTransferPlan) => input),
    setCollisionVersionAdds: vi.fn(async (input: ByteTransferPlan) => input)
  }
  const writer = { overwrite: {}, versions: {} } as unknown as FileWriter
  let hook!: ReviewChoices

  function Harness() {
    hook = useReviewChoices({
      plan: plan(['/a']),
      coordinator: coordinator as unknown as TransferCoordinator,
      writer,
      observed: [],
      onPlan: () => {}
    })
    return null
  }
  await render(<Harness />)

  await act(async () => {
    await hook.choose('/a', Decision.Replace)
  })
  expect(coordinator.setCollisionOverwrites).not.toHaveBeenCalled()
  expect(hook.result?.message).toContain(
    'Check the destination again before replacing'
  )
})

it('replaces the copy the destination shows, not the first version it listed', async () => {
  // The destination names the copy a person reviewed as current. A path can hold
  // older versions, and picking the first one listed asks to replace a copy
  // nobody chose — the coordinator refuses it as changed.
  const coordinator = {
    setCollisionSkips: vi.fn(async (input: ByteTransferPlan) => input),
    setCollisionOverwrites: vi.fn(async (input: ByteTransferPlan) => input),
    setCollisionVersionAdds: vi.fn(async (input: ByteTransferPlan) => input)
  }
  const writer = { overwrite: {}, versions: {} } as unknown as FileWriter
  let hook!: ReviewChoices

  function Harness() {
    hook = useReviewChoices({
      plan: plan(['/a', '/b']),
      coordinator: coordinator as unknown as TransferCoordinator,
      writer,
      observed: [
        { id: 'old:/a', path: '/a', size: 1, updatedAt: 1, isCurrent: false },
        { id: 'now:/a', path: '/a', size: 1, updatedAt: 2, isCurrent: true },
        { id: 'now:/b', path: '/b', size: 1, updatedAt: 2, isCurrent: true }
      ],
      onPlan: () => {}
    })
    return null
  }
  await render(<Harness />)

  await act(async () => {
    await hook.chooseAll(Decision.Replace)
  })
  expect(coordinator.setCollisionOverwrites).toHaveBeenCalledOnce()
  const saved = (
    coordinator.setCollisionOverwrites.mock.calls[0] as unknown as [
      ByteTransferPlan,
      FileWriter,
      { path: string; observedId: string }[]
    ]
  )[2]
  expect(saved).toEqual([
    { path: '/a', observedId: 'now:/a' },
    { path: '/b', observedId: 'now:/b' }
  ])
})
