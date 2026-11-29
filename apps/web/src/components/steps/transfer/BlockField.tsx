import { useEffect, useRef, useState } from 'react'
import {
  blockScaleNote,
  runBlockField,
  type BlockBin,
  type RunBlockField
} from '@/lib/run-blocks'
import { Measure } from './Measure'

/**
 * A group's blocks, one cell each where they fit.
 *
 * One strip of ten-pixel blocks with a two-pixel gap, square-cornered because at
 * this size a corner is most of the block, filling the box left to right. A block
 * is the unit of the run and the run has one shape, a line of them, so the scale
 * grows the block rather than the row it sits in.
 *
 * The box is measured: the card's width comes from a clamp on the viewport, so a
 * constant here would be wrong at every other width.
 * Past capacity one cell stands for several blocks, and the ratio is printed
 * beside it. A picture that needs a legend to be readable has to show the legend.
 *
 * A cell has two states. It lights faintly once every part of its block has been
 * sent, and solidly when the bin is committed: one finalize pins a bin, so
 * confirmation arrives for the whole group at once, and half a group's solid cells
 * would claim blocks the destination has not confirmed. The tile one section down is
 * the same wait at a finer grain, one block's parts.
 *
 * It sits under the group it belongs to. The run has one measured headline: files
 * confirmed. A second strip of blocks there would answer a question nobody asked at
 * that altitude; under a group, the blocks are that group's own size.
 */
const CELL = 10
const GAP = 2

export function BlockField({
  bins,
  slabBytes,
  sent,
  label
}: {
  bins: readonly BlockBin[]
  slabBytes: number
  /** Blocks the commit in flight has sent. Absent when nothing is sending. */
  sent?: number
  /** What this field measures, for the people who cannot see it. */
  label: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const element = box.current
    if (!element) return
    const measure = (next: number) => setWidth(Math.floor(next))
    measure(element.getBoundingClientRect().width)
    // ResizeObserver is the only way to hear a clamp change: the card's own width
    // comes from the viewport, and a window resize event is one step behind it.
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) measure(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const field = runBlockField(bins, {
    slabBytes,
    capacity: Math.floor((width + GAP) / (CELL + GAP)),
    ...(sent === undefined ? {} : { sent })
  })
  const note = blockScaleNote(field)
  // The number names the state it counts: blocks on the wire while the commit is
  // in flight, and confirmed blocks once it answers.
  const inFlight = field.lit === 0 && field.sent > 0
  const figure = inFlight
    ? `${field.sent} of ${field.total} sent`
    : `${field.lit} of ${field.total}`
  // The box stays while there is nothing to draw, so the width that decides the
  // scale can arrive on the next frame.
  if (field.total === 0) return null
  return (
    <div data-slot="run-blocks">
      <Measure
        name={inFlight ? 'Blocks sent' : 'Blocks committed'}
        value={figure}
        question="What a block is"
        explanation="Sia saves your files in blocks of about 40 MB. Each square is one block, or a few when they don't all fit on the line. A square brightens when Sia has taken its last piece, and the whole group turns solid together when Sia confirms the copy. The pieces below are one block at a finer grain."
      />
      <div
        ref={box}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={field.total}
        aria-valuenow={inFlight ? field.sent : field.lit}
        aria-valuetext={`${inFlight ? `${field.sent} of ${field.total} blocks sent, ${field.lit} confirmed` : `${field.lit} of ${field.total} blocks confirmed`}${
          note ? ` (${note})` : ''
        }`}
        className="flex min-h-2.5 items-center gap-0.5"
      >
        {Array.from({ length: field.cells }, (_, cell) => (
          <i
            key={cell}
            data-cell={cell}
            data-lit={cell < field.filled ? '' : undefined}
            data-sent={
              cell >= field.filled && cell < field.filled + field.sentCells
                ? ''
                : undefined
            }
            className={CELL_TONE[cellTone(field, cell)]}
          />
        ))}
      </div>
      {note && (
        <small className="mt-1.5 block text-xs text-ink-faint tabular-nums">
          {note}
        </small>
      )}
    </div>
  )
}

/** What one cell shows: the block it stands for is confirmed, sent, or not yet. */
enum CellTone {
  Confirmed = 'confirmed',
  Sent = 'sent',
  Waiting = 'waiting'
}

const CELL_TONE: Record<CellTone, string> = {
  [CellTone.Confirmed]:
    'size-2.5 bg-primary transition-colors motion-reduce:transition-none',
  // Half the fill of a confirmed block: the parts arrived and the commit has not
  // answered, which is the state the tile below shows one block at a time.
  [CellTone.Sent]: 'size-2.5 bg-primary/45',
  [CellTone.Waiting]: 'size-2.5 bg-line-strong'
}

function cellTone(field: RunBlockField, cell: number): CellTone {
  if (cell < field.filled) return CellTone.Confirmed
  if (cell < field.filled + field.sentCells) return CellTone.Sent
  return CellTone.Waiting
}
