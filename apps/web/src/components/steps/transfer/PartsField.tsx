import { cellOrder, litCells, slotsFor } from './parts-field'

/**
 * One block, drawn as the cells its parts fill.
 *
 * This region replaces a bar while a block is on its way to Sia. A bar fills left
 * to right, and shards do not arrive in index order, so the field lights cells in
 * the order the write session reported, and the count beside it carries the
 * in-flight detail.
 *
 * The region keeps one height whether it holds the bar or the field, so nothing
 * below it moves at the swap. A screen that jumped when work started would read
 * as a failure.
 *
 * `BlockField` draws thirty cells for a group's blocks at their own size, so one
 * block's parts and its group's blocks are marks of the same kind. An upload that
 * spans several slabs reports parts across all of them, so a cell stands for the
 * parts that share it and waits for them all, the rule a scaled cell on the run's
 * field follows one level up.
 */
export function PartsField({
  parts,
  totalParts,
  seed,
  label
}: {
  /** Parts of the block the destination has reported as sent. */
  parts: number
  totalParts: number
  /** A hash of the block's name, so the same block fills the same way twice. */
  seed: number
  /** What this field is measuring, for the people who cannot see it. */
  label: string
}) {
  const slots = slotsFor(totalParts)
  const lit = litCells(parts, totalParts, seed)
  const order = cellOrder(seed, slots)
  // Cells are drawn in lattice order and lit in arrival order: the picture is
  // scrambled and the geometry stays fixed.
  const rank = new Map(order.map((cell, index) => [cell, index]))
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={totalParts}
      aria-valuenow={parts}
      aria-valuetext={`${parts} of ${totalParts} parts`}
      data-slot="parts-field"
      className="flex items-center py-1"
    >
      {slots > 0 && (
        <div
          aria-hidden="true"
          data-slot="parts-field-cells"
          // Six across and five down is a rectangle a person reads as one
          // block; a column wider than its cell would turn thirty cells into
          // thirty dots with space between them. The literal is what Tailwind
          // finds when it builds the stylesheet; an interpolated class name is
          // a rule nobody emits.
          className="grid grid-cols-6 gap-0.5"
        >
          {Array.from({ length: slots }, (_, cell) => (
            <i
              key={cell}
              data-cell={rank.get(cell)}
              data-lit={lit.has(cell) ? '' : undefined}
              className={
                lit.has(cell)
                  ? 'size-2.5 bg-primary'
                  : 'size-2.5 bg-panel-sunken'
              }
            />
          ))}
        </div>
      )}
    </div>
  )
}
