import { describe, expect, it } from 'vitest'
import {
  ItemState,
  PlanMechanism,
  SelectionKind,
  OUTCOME,
  Placement
} from '@sozos/contracts'
import { parseTransferCheckpoint, parseTransferPlan } from '../checkpoint'
import { checkpoint, plan, referencePlan } from './fixtures'

/** A plan with one item's mutation applied, for records that are mid-run. */
function withItem(mutation: Record<string, unknown>) {
  const base = plan()
  return {
    ...base,
    items: [{ ...base.items[0]!, ...mutation }]
  } as unknown as ReturnType<typeof plan>
}

describe('a reviewed plan', () => {
  it('round trips the plan this build writes and hands back a detached copy', () => {
    const input = plan()
    const parsed = parseTransferPlan(input)
    expect(parsed).toEqual(input)
    expect(parsed.items[0]).not.toBe(input.items[0])
    input.items[0]!.retryCount = 9
    expect(parsed.items[0]!.retryCount).toBe(0)
  })

  it('refuses a field it does not know instead of carrying it forward', () => {
    expect(() => parseTransferPlan({ ...plan(), extra: 1 })).toThrow(
      'Invalid transfer intent'
    )
    expect(() =>
      parseTransferCheckpoint({ ...checkpoint(), state: 'reviewing' }, 'job')
    ).toThrow('Invalid saved import')
  })

  it('refuses a record id that would be read as another record’s preview', () => {
    // A preview is stored as `preview:<record>[:<item>[:<size>]]` and read by its
    // first segment, so an id with a separator in it could be attributed to another
    // record — or be skipped by the record that owns it.
    expect(() => parseTransferPlan(plan({ id: 'job:two' }))).toThrow(
      'Invalid transfer intent'
    )
    expect(() => parseTransferPlan(referencePlan({ id: 'job:two' }))).toThrow(
      'Invalid transfer intent'
    )
    // A preview's own plan is named by that root, which carries a separator.
    expect(parseTransferPlan(plan({ id: 'preview:job_a:item:64' })).id).toBe(
      'preview:job_a:item:64'
    )
    expect(() => parseTransferPlan(plan({ id: 'preview:' }))).toThrow(
      'Invalid transfer intent'
    )
  })

  it('refuses a summary that disagrees with its items', () => {
    expect(() => parseTransferPlan(plan({ itemCount: 2 }))).toThrow(
      'Invalid transfer intent'
    )
    expect(() => parseTransferPlan(plan({ totalSize: 6 }))).toThrow(
      'Invalid transfer intent'
    )
  })

  it('refuses a path that does not follow from its own name and folder', () => {
    // A reviewed path is built by traversal; one that a provider label produced
    // would write to a place nobody looked at.
    const base = plan()
    const file = { ...base.items[0]!.selection.file, path: '/Folder/other' }
    expect(() =>
      parseTransferPlan({
        ...base,
        items: [
          { ...base.items[0]!, selection: { kind: SelectionKind.File, file } }
        ]
      } as unknown as ReturnType<typeof plan>)
    ).toThrow('Invalid transfer intent')
  })

  it('refuses two items reviewed to the same path', () => {
    const base = plan()
    const item = base.items[0]!
    expect(() =>
      parseTransferPlan({
        ...base,
        itemCount: 2,
        totalSize: 10,
        items: [item, { ...item, id: 'other' }]
      } as unknown as ReturnType<typeof plan>)
    ).toThrow('Invalid transfer intent')
  })

  it('refuses a receipt the writer could not have produced', () => {
    const receipt = { metadataId: 'm', contentHash: `sha256:${'a'.repeat(64)}` }
    for (const mutation of [
      { receipt },
      { receipt, state: ItemState.Completed },
      { receipt, state: ItemState.Completed, objectId: 'o' },
      {
        receipt: { ...receipt, contentHash: 'md5:abc' },
        state: ItemState.Completed,
        objectId: 'o'
      },
      {
        receipt: { ...receipt, extra: 1 },
        state: ItemState.Completed,
        objectId: 'o'
      }
    ]) {
      expect(
        () => parseTransferPlan(withItem(mutation)),
        JSON.stringify(mutation)
      ).toThrow('Invalid transfer intent')
    }
    expect(() =>
      parseTransferPlan(
        withItem({
          receipt,
          state: ItemState.Completed,
          objectId: 'o',
          outcome: { kind: OUTCOME.committed }
        })
      )
    ).toThrow('Invalid transfer intent')
  })

  it('accepts a receipt only on a committed item that also carries its metadata', () => {
    const base = plan()
    const parsed = parseTransferPlan({
      ...base,
      items: [
        {
          ...base.items[0]!,
          state: ItemState.Completed,
          objectId: 'o',
          outcome: { kind: OUTCOME.committed },
          receipt: { metadataId: 'm', contentHash: `sha256:${'a'.repeat(64)}` },
          selection: {
            ...base.items[0]!.selection,
            output: {
              name: 'a',
              type: 'text/plain',
              size: 5,
              directory: '/Folder',
              createdAt: 1,
              updatedAt: 1,
              typeBasis: 'reported',
              timeBasis: 'source'
            }
          }
        }
      ]
    } as unknown as ReturnType<typeof plan>)
    expect(parsed.items[0]!.receipt?.metadataId).toBe('m')
  })

  it('refuses an output whose basis contradicts the source it describes', () => {
    // "reported" must quote the provider's own type; "unknown" must not pretend.
    const base = plan()
    for (const output of [
      { typeBasis: 'unknown', type: 'image/png' },
      { typeBasis: 'reported', type: 'image/png' }
    ])
      expect(() =>
        parseTransferPlan({
          ...base,
          items: [
            {
              ...base.items[0]!,
              selection: {
                ...base.items[0]!.selection,
                output: {
                  name: 'a',
                  size: 5,
                  directory: '/Folder',
                  createdAt: 1,
                  updatedAt: 1,
                  timeBasis: 'source',
                  ...output
                }
              }
            }
          ]
        } as unknown as ReturnType<typeof plan>)
      ).toThrow('Invalid transfer intent')
  })
})

describe('a saved checkpoint', () => {
  it('accepts the record this build writes', () => {
    expect(parseTransferCheckpoint(checkpoint(), 'job').status).toBe('ready')
  })

  it('refuses a record saved under another job id', () => {
    expect(() => parseTransferCheckpoint(checkpoint(), 'other')).toThrow(
      'Invalid saved import'
    )
  })

  it('refuses progress counts that its items do not support', () => {
    const cp = checkpoint()
    expect(() =>
      parseTransferCheckpoint(
        { ...cp, progress: { ...cp.progress, completedCount: 1 } },
        'job'
      )
    ).toThrow('Inconsistent')
  })

  it('refuses a status its items cannot support', () => {
    for (const status of [
      'completed',
      'completed-with-errors',
      'needs-reconciliation'
    ] as const)
      expect(() =>
        parseTransferCheckpoint({ ...checkpoint(), status }, 'job')
      ).toThrow('Inconsistent')
  })

  it('refuses a run whose watermark is not the last committed item', () => {
    const cp = checkpoint()
    expect(() =>
      parseTransferCheckpoint({ ...cp, lastCompletedIndex: 0 }, 'job')
    ).toThrow('Inconsistent')
  })

  it('refuses an uncertain write that would be retried as if nothing had happened', () => {
    expect(() =>
      parseTransferPlan(
        withItem({
          state: ItemState.Failed,
          outcome: { kind: OUTCOME.unknown },
          retryable: true
        })
      )
    ).toThrow('Invalid transfer intent')
  })

  it('refuses a pending item that already carries the marks of an attempt', () => {
    for (const mutation of [
      { attemptId: 'a' },
      { objectId: 'o' },
      { retryCount: 1 },
      { retryable: true }
    ])
      expect(
        () => parseTransferPlan(withItem(mutation)),
        JSON.stringify(mutation)
      ).toThrow('Invalid transfer intent')
  })

  it('refuses an item that claims to be in progress without an attempt to resume', () => {
    expect(() =>
      parseTransferPlan(withItem({ state: ItemState.InProgress }))
    ).toThrow('Invalid transfer intent')
  })
})

describe('a reference copy', () => {
  /** The record loosened enough to write down things a person could not. */
  type Mutable = {
    totalSize: number
    items: {
      state?: string
      outcome?: { kind: string }
      objectId?: string
      receipt?: { metadataId: string; contentHash: string }
      selection: {
        object: {
          objectId: string
          size: number
          metadata: number[]
          extra?: number
        }
        policy: {
          conflict: string
          metadata: { kind: string; bytes?: number[] }
        }
      }
    }[]
  }
  const written = (): Mutable =>
    structuredClone(referencePlan()) as unknown as Mutable

  it('round trips the record, which is a different shape and not a byte plan', () => {
    const input = referencePlan()
    expect(parseTransferPlan(input)).toEqual(input)
  })

  it('refuses an object it could not have been given', () => {
    for (const mutate of [
      (p: Mutable) => (p.items[0]!.selection.object.size = -1),
      (p: Mutable) => (p.items[0]!.selection.object.metadata = [256]),
      (p: Mutable) => (p.items[0]!.selection.object.objectId = ''),
      (p: Mutable) => (p.totalSize = 6),
      (p: Mutable) => (p.items[0]!.selection.object.extra = 1),
      (p: Mutable) =>
        (p.items[0]!.selection.policy.metadata = { kind: 'merge' }),
      (p: Mutable) => (p.items[0]!.selection.policy.conflict = 'overwrite')
    ]) {
      const candidate = written()
      mutate(candidate)
      expect(() => parseTransferPlan(candidate)).toThrow(
        'Invalid transfer intent'
      )
    }
  })

  it('refuses a byte plan wearing a reference mechanism, and the reverse', () => {
    expect(() =>
      parseTransferPlan({
        ...plan(),
        mechanism: PlanMechanism.Reference
      } as never)
    ).toThrow('Invalid transfer intent')
    expect(() =>
      parseTransferPlan({
        ...referencePlan(),
        placement: Placement.PreservePath
      } as never)
    ).toThrow('Invalid transfer intent')
  })

  it('refuses a reference item carrying a receipt, which is a byte write', () => {
    const candidate = written()
    candidate.items[0]!.state = ItemState.Completed
    candidate.items[0]!.outcome = { kind: OUTCOME.committed }
    candidate.items[0]!.objectId = 'object'
    candidate.items[0]!.receipt = {
      metadataId: 'm',
      contentHash: `sha256:${'a'.repeat(64)}`
    }
    expect(() => parseTransferPlan(candidate)).toThrow(
      'Invalid transfer intent'
    )
  })
})

it('accepts import-time metadata from a source that reported no usable date', () => {
  const base = plan()
  const item = base.items[0]!
  const parsed = parseTransferPlan({
    ...base,
    items: [
      {
        ...item,
        selection: {
          ...item.selection,
          file: { ...item.selection.file, modifiedTime: 0 },
          output: {
            name: 'a',
            type: 'text/plain',
            size: 5,
            directory: '/Folder',
            createdAt: 9,
            updatedAt: 9,
            typeBasis: 'reported',
            timeBasis: 'import-time'
          }
        }
      }
    ]
  } as unknown as ReturnType<typeof plan>)
  const selection = parsed.items[0]!.selection
  expect(
    selection.kind === SelectionKind.File ? selection.output?.timeBasis : null
  ).toBe('import-time')
})
