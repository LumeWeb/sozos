import type { ObservedDestinationFile } from '@sozos/contracts'

/** Where the destination read has got to. */
export enum InventoryState {
  Idle = 'idle',
  Checking = 'checking',
  Ready = 'ready',
  Error = 'error'
}

type InventoryReader = {
  inspectExisting?: (
    paths: readonly string[]
  ) => Promise<readonly ObservedDestinationFile[]>
}

// A changed review key may start a new observation before the previous read
// finishes, and neither result authorizes writes. One read at a time keeps the
// destination's answer to the newest question rather than to whichever replied.
const pendingReads = new WeakMap<InventoryReader, Promise<void>>()

export async function inspectReviewDestination(
  writer: InventoryReader,
  planId: string,
  paths: readonly string[]
) {
  if (!writer.inspectExisting)
    throw new Error(
      'This destination cannot check existing files. Import is paused.'
    )
  const previous = pendingReads.get(writer)
  let release!: () => void
  const turn = new Promise<void>((resolve) => {
    release = resolve
  })
  pendingReads.set(writer, turn)
  try {
    await previous
    const matches = await writer.inspectExisting(paths)
    const selected = new Set(paths)
    if (
      !Array.isArray(matches) ||
      matches.some((file) => !selected.has(file.path))
    )
      throw new Error('Destination returned an invalid file inventory')
    return { planId, matches }
  } finally {
    release()
    if (pendingReads.get(writer) === turn) pendingReads.delete(writer)
  }
}
