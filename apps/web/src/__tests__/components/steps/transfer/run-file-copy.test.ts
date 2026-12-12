import { expect, it } from 'vitest'
import { PreviewStatus } from '@/lib/thumbnail-jobs'
import {
  ItemState,
  SelectionKind,
  type FileResource,
  type FileTransferItem,
  OUTCOME,
  NOT_COMMITTED
} from '@sozos/contracts'
import { PREVIEW_SIZES } from '@/lib/thumbnail-jobs'
import {
  FILE_ROW_COPY,
  PREVIEW_STATE_COPY,
  blockCaption,
  fileLabel,
  previewLine,
  readCaption,
  sendingParts
} from '@/components/steps/transfer/run-file-copy'

/**
 * Eleven answers, one row.
 *
 * Each case below is one thing a row can truthfully say, and the table is the
 * whole decision: a confirmed copy with an overwrite has its own sentence, an
 * unconfirmed overwrite says both things are unknown, and a
 * live write has no result at all. The sentences are the copy table's, so a test
 * cannot pass against prose that has drifted from the screen.
 */

const resource: FileResource = {
  id: 'file-0',
  name: 'file-a.bin',
  path: '/synthetic/file-a.bin',
  parentId: 'root',
  size: 2048 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'application/octet-stream'
}

function item(
  state: FileTransferItem['state'] = ItemState.Completed,
  extra: Partial<FileTransferItem> = {}
): FileTransferItem {
  return {
    id: 'item-0',
    state,
    retryCount: 0,
    selection: { kind: SelectionKind.File, file: resource },
    ...extra
  }
}

/** The two answers an overwrite can be: replace the current copy, or add one. */
function overwriting(
  action: 'overwrite-current' | 'add-version',
  state: FileTransferItem['state'] = ItemState.Completed
): FileTransferItem {
  const conflict =
    action === 'add-version'
      ? { action, observedIds: ['copy-0'] }
      : { action, observedId: 'copy-0' }
  return item(state, {
    selection: { kind: SelectionKind.File, file: resource, conflict }
  })
}

it('says what happened to a copy that replaced one', () => {
  expect(fileLabel(overwriting('overwrite-current'), 'committed', false)).toBe(
    FILE_ROW_COPY.replaced
  )
  // The delete failed after the write: the copy is saved, the old one is still
  // there, and a row that said "removed" would name a removal that did not happen.
  expect(
    fileLabel(
      { ...overwriting('overwrite-current'), error: 'delete failed' },
      'committed',
      false
    )
  ).toBe(FILE_ROW_COPY.replacedStillThere)
})

it('will not guess which half of an overwrite happened', () => {
  expect(fileLabel(overwriting('overwrite-current'), 'unknown', false)).toBe(
    FILE_ROW_COPY.overwriteUncertain
  )
})

it('names a version when that is what was asked for', () => {
  expect(fileLabel(overwriting('add-version'), 'committed', false)).toBe(
    FILE_ROW_COPY.versionConfirmed
  )
})

it('says a plain confirmed copy once', () => {
  expect(fileLabel(item(), 'committed', false)).toBe(FILE_ROW_COPY.committed)
})

it('says an unconfirmed copy may have arrived', () => {
  expect(fileLabel(item(ItemState.Failed), 'unknown', false)).toBe(
    FILE_ROW_COPY.mayHaveArrived
  )
})

it('sends a file back to review when the destination asked for it', () => {
  const needsReview = item(ItemState.Failed, {
    outcome: {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.freshReviewRequired
    }
  })
  expect(fileLabel(needsReview, 'known-not-committed', false)).toBe(
    FILE_ROW_COPY.reviewAgain
  )
  // Any other refusal is a plain "not written".
  const skipped = item(ItemState.Skipped, {
    outcome: {
      kind: OUTCOME.knownNotCommitted,
      reason: NOT_COMMITTED.collisionSkipped
    }
  })
  expect(fileLabel(skipped, 'known-not-committed', false)).toBe(
    FILE_ROW_COPY.notWritten
  )
})

it('says a live write is running, and that a pause is waiting for it', () => {
  expect(fileLabel(item(ItemState.InProgress), undefined, false)).toBe(
    FILE_ROW_COPY.importing
  )
  expect(fileLabel(item(ItemState.InProgress), undefined, true)).toBe(
    FILE_ROW_COPY.finishingThenPause
  )
})

it('says a file that has not started is waiting', () => {
  expect(fileLabel(item(ItemState.Pending), undefined, false)).toBe(
    FILE_ROW_COPY.waiting
  )
})

it('puts the block next to the scale its cells are drawn at', () => {
  // 40 parts do not fit one cell each, so the legend says what one cell is.
  expect(blockCaption(sendingParts(10, 40), 40)).toBe(
    'sending 10 of 40 parts · 1 cell = 2 parts'
  )
  // Two parts do, and a scale of one is not worth a legend.
  expect(blockCaption(sendingParts(2, 2), 2)).toBe('sending 2 of 2 parts')
})

it('measures reading without claiming the copy is done', () => {
  expect(
    readCaption({ bytes: undefined, size: 2048, complete: false }, undefined)
  ).toBe(FILE_ROW_COPY.readStarting)
  expect(
    readCaption({ bytes: 2048, size: 2048, complete: true }, undefined)
  ).toBe(FILE_ROW_COPY.readSent)
  // A file larger than a slab sends while it is still being read, so the parts
  // are named under a read count that is still climbing.
  expect(
    readCaption(
      { bytes: 1024, size: 4096, complete: false },
      {
        parts: 3,
        totalParts: 40
      }
    )
  ).toBe('1 KB of 4 KB read from your drive · sending 3 of 40 parts')
  expect(
    readCaption(
      { bytes: 1024, size: 4096, complete: false },
      {
        parts: 0,
        totalParts: 40
      }
    )
  ).toBe('1 KB of 4 KB read from your drive')
})

it('gives each preview width its own answer', () => {
  expect(previewLine({ 64: PreviewStatus.Confirmed }, PREVIEW_SIZES)).toBe(
    `Previews: 64px ${PREVIEW_STATE_COPY.confirmed} · 512px ${PREVIEW_STATE_COPY.waiting}`
  )
  expect(
    previewLine(
      { 64: PreviewStatus.NeedsChecking, 512: PreviewStatus.Unavailable },
      PREVIEW_SIZES
    )
  ).toBe(
    `Previews: 64px ${PREVIEW_STATE_COPY[PreviewStatus.NeedsChecking]} · 512px ${PREVIEW_STATE_COPY.unavailable}`
  )
})
