import { expect, it } from 'vitest'
import {
  planWriteGroups,
  replacementsFirst,
  type GroupableItem
} from '../grouping'

const MB = 1024 * 1024
const slab = 40 * MB

function file(path: string, size: number): GroupableItem {
  return { id: `id:${path}`, path, size }
}

it('fills one slab before opening the next group', () => {
  const groups = planWriteGroups(
    [file('/a', 20 * MB), file('/b', 19 * MB), file('/c', 30 * MB)],
    { maxBytes: slab, maxItems: 256 }
  )
  expect(groups.map((group) => group.items.map((item) => item.path))).toEqual([
    ['/a', '/b'],
    ['/c']
  ])
  expect(groups[0]!.bytes).toBe(39 * MB)
})

it('keeps small files together instead of giving each its own slab', () => {
  // 200 reviewed 19 KB photos share one group and one slab.
  const photos = Array.from({ length: 200 }, (_, index) =>
    file(`/Plants/Flowers/${index}.jpg`, 19 * 1024)
  )
  const groups = planWriteGroups(photos, { maxBytes: slab, maxItems: 256 })
  expect(groups).toHaveLength(1)
  expect(groups[0]!.items).toHaveLength(200)
})

it('splits at the item limit so one failure cannot put hundreds of rows in front of a person', () => {
  const photos = Array.from({ length: 600 }, (_, index) =>
    file(`/f/${index}.jpg`, 1024)
  )
  const groups = planWriteGroups(photos, { maxBytes: slab, maxItems: 256 })
  expect(groups.map((group) => group.items.length)).toEqual([256, 256, 88])
})

it('gives a file larger than the limit a group of its own', () => {
  const groups = planWriteGroups(
    [file('/a.mov', 300 * MB), file('/b.jpg', MB)],
    { maxBytes: slab, maxItems: 256 }
  )
  expect(groups.map((group) => group.items.map((item) => item.path))).toEqual([
    ['/a.mov'],
    ['/b.jpg']
  ])
})

it('is reproducible, which is what makes a resumed run group the same files', () => {
  const items = [file('/z', 10 * MB), file('/a', 10 * MB), file('/m', 10 * MB)]
  const first = planWriteGroups(items, { maxBytes: slab, maxItems: 256 })
  const shuffled = planWriteGroups([...items].reverse(), {
    maxBytes: slab,
    maxItems: 256
  })
  expect(first).toEqual(shuffled)
  expect(first[0]!.items.map((item) => item.path)).toEqual(['/a', '/m', '/z'])
})

it('groups only what is left, so a resume needs no stored grouping', () => {
  const items = [file('/a', 30 * MB), file('/b', 30 * MB)]
  const all = planWriteGroups(items, { maxBytes: slab, maxItems: 256 })
  expect(all).toHaveLength(2)
  const resumed = planWriteGroups(items.slice(1), {
    maxBytes: slab,
    maxItems: 256
  })
  expect(resumed).toHaveLength(1)
  expect(resumed[0]!.items[0]!.path).toBe('/b')
})

it('rejects a size it cannot pack from instead of guessing', () => {
  for (const size of [-1, Number.NaN, 1.5])
    expect(() =>
      planWriteGroups([file('/a', size)], { maxBytes: slab, maxItems: 256 })
    ).toThrow(/unusable/)
})

it('gives an empty file its own group instead of failing the plan', () => {
  // A review admits a zero-byte file, so packing has to answer for one: the
  // destination decides what an empty object means, and the rest of the plan is not
  // held hostage to that answer.
  const groups = planWriteGroups(
    [file('/empty', 0), file('/b', 2 * MB), file('/c', 1 * MB)],
    { maxBytes: slab, maxItems: 256 }
  )
  expect(groups.map((group) => group.items.map((item) => item.path))).toEqual([
    ['/b', '/c'],
    ['/empty']
  ])
})

it('keeps two reviewed files that share a path apart, so neither takes the other’s bytes', () => {
  // The packer keys a group by the string it is given, and this adapter gives it
  // the path. A plan names each path once, but a repeat must still be two items
  // with their own sizes rather than one claiming both.
  const shared = [
    { id: 'first', path: '/a', size: 10 },
    { id: 'second', path: '/a', size: 20 }
  ]
  const groups = planWriteGroups(shared, { maxBytes: 100, maxItems: 10 })
  expect(groups).toHaveLength(1)
  expect(groups[0]!.bytes).toBe(30)
  expect(groups[0]!.items.map((item) => item.id)).toEqual(['first', 'second'])
})

it('keeps a repeated path apart from a real path spelled like its copy', () => {
  // A duplicate download is named `/a (1)`, which is exactly what a suffix on a
  // repeated path would spell. Every reviewed item must still be planned once.
  const plan = [
    { id: 'first', path: '/a', size: 10 },
    { id: 'second', path: '/a', size: 20 },
    { id: 'named', path: '/a (1)', size: 30 }
  ]
  const groups = planWriteGroups(plan, { maxBytes: 100, maxItems: 10 })
  const planned = groups.flatMap((group) => group.items.map((item) => item.id))
  expect([...planned].sort()).toEqual(['first', 'named', 'second'])
  expect(groups.reduce((total, group) => total + group.bytes, 0)).toBe(60)
})

it('plans nothing for nothing', () => {
  expect(planWriteGroups([], { maxBytes: slab, maxItems: 256 })).toEqual([])
})

it('packs an alternating large-file library into the slabs it needs, not one per file', () => {
  const oneSlab = 40 * 1024 * 1024
  // 21 MB and 20 MB alternating: path order fits exactly one per slab.
  const items = Array.from({ length: 20 }, (_, index) => ({
    id: `f${index}`,
    path: `/f${String(index).padStart(2, '0')}`,
    size: (index % 2 === 0 ? 21 : 20) * 1024 * 1024
  }))
  const groups = planWriteGroups(items, {
    maxBytes: oneSlab * 4,
    maxItems: 1024
  })
  const slabCount = groups.reduce(
    (total, group) => total + Math.ceil(group.bytes / oneSlab),
    0
  )
  // 20 files of ~20 MB are 410 MB, which is 11 slabs at best.
  expect(slabCount).toBe(11)
})

it('breaks a size tie on the path, so a resume packs the same groups', () => {
  const same = [
    { id: 'b', path: '/b', size: 10 },
    { id: 'a', path: '/a', size: 10 },
    { id: 'c', path: '/c', size: 10 }
  ]
  const limits = { maxBytes: 30, maxItems: 2 }
  const first = planWriteGroups(same, limits)
  const again = planWriteGroups([...same].reverse(), limits)
  expect(again).toEqual(first)
  expect(first.map((group) => group.items.map((item) => item.path))).toEqual([
    ['/a', '/b'],
    ['/c']
  ])
})

it('returns groups in path order even though it filled them by size', () => {
  const groups = planWriteGroups(
    [
      { id: 'big', path: '/z-big', size: 8 },
      { id: 'small', path: '/a-small', size: 1 }
    ],
    { maxBytes: 40, maxItems: 10 }
  )
  expect(groups).toHaveLength(1)
  expect(groups[0]!.items.map((item) => item.path)).toEqual([
    '/a-small',
    '/z-big'
  ])
})

it('runs the steps that free space before the ones that only add', () => {
  const steps = [
    { name: 'add-1', frees: false },
    { name: 'replace-1', frees: true },
    { name: 'add-2', frees: false },
    { name: 'replace-2', frees: true }
  ]
  expect(
    replacementsFirst(steps, (step) => step.frees).map((step) => step.name)
  ).toEqual(['replace-1', 'replace-2', 'add-1', 'add-2'])
})

it('leaves a plan that only replaces, or only adds, in plan order', () => {
  const onlyReplacements = [
    { name: 'replace-1', frees: true },
    { name: 'replace-2', frees: true }
  ]
  const onlyAdds = [
    { name: 'add-1', frees: false },
    { name: 'add-2', frees: false }
  ]
  expect(
    replacementsFirst(onlyReplacements, (step) => step.frees).map(
      (step) => step.name
    )
  ).toEqual(['replace-1', 'replace-2'])
  expect(
    replacementsFirst(onlyAdds, (step) => step.frees).map((step) => step.name)
  ).toEqual(['add-1', 'add-2'])
})
