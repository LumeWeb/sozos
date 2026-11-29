import { expect, it, vi } from 'vitest'
import { inspectReviewDestination } from '@/lib/review-inventory'

it('rejects inventory rows outside the selected paths instead of treating the scan as complete', async () => {
  const inspectExisting = vi.fn(async () => [
    { path: '/other', id: 'remote', size: 1 }
  ])
  await expect(
    inspectReviewDestination({ inspectExisting }, 'plan-1', ['/selected'])
  ).rejects.toThrow(/invalid file inventory/i)
  expect(inspectExisting).toHaveBeenCalledOnce()
  expect(inspectExisting).toHaveBeenCalledWith(['/selected'])
})

it('preserves every observed version at a path for explicit review', async () => {
  const matches = [
    { path: '/selected', id: 'v1', size: 1 },
    { path: '/selected', id: 'v2', size: 1 }
  ]
  const inspectExisting = vi.fn(async () => matches)
  await expect(
    inspectReviewDestination({ inspectExisting }, 'plan-1', ['/selected'])
  ).resolves.toEqual({ planId: 'plan-1', matches })
})

it('serializes consecutive checks through the same destination reader', async () => {
  let finishFirst!: (
    matches: { path: string; id: string; size: number }[]
  ) => void
  let active = false
  const inspectExisting = vi.fn(async (paths: readonly string[]) => {
    if (active)
      throw new Error('Destination inventory refresh already in progress')
    active = true
    try {
      if (paths[0] === '/first')
        return await new Promise<{ path: string; id: string; size: number }[]>(
          (resolve) => {
            finishFirst = resolve
          }
        )
      return [{ path: '/second', id: 'new', size: 1 }]
    } finally {
      active = false
    }
  })
  const writer = { inspectExisting }
  const first = inspectReviewDestination(writer, 'plan-1', ['/first'])
  const second = inspectReviewDestination(writer, 'plan-1', ['/second'])
  await Promise.resolve()
  expect(inspectExisting).toHaveBeenCalledTimes(1)
  finishFirst([{ path: '/first', id: 'old', size: 1 }])
  await expect(first).resolves.toMatchObject({ matches: [{ id: 'old' }] })
  await expect(second).resolves.toMatchObject({ matches: [{ id: 'new' }] })
  expect(inspectExisting).toHaveBeenCalledTimes(2)
})

it('rejects a writer without inventory rather than interpreting it as no conflicts', async () => {
  await expect(
    inspectReviewDestination({}, 'plan-1', ['/selected'])
  ).rejects.toThrow(/cannot check existing files/i)
})
