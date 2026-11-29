import { useMigration } from '@/context'
import { Checkbox } from '@/components/ui/checkbox'
import { SIA_OPTIMAL_DATA_BYTES } from '@sozos/sia-storage'
import { formatBytes } from '@/lib/utils'

/**
 * The one optional thing this screen decides: whether eligible images get a
 * preview written beside them.
 *
 * Its cost is a block: previews for a whole import travel in one extra commit, so
 * the figure the person needs is that block's capacity, ahead of any per-file
 * estimate. Off is the default: the Sia app makes its own thumbnails, and a feature
 * that spends space has to be asked for.
 *
 * The context holds the value and the preference it writes; this file draws the
 * choice and the sentence that makes its cost legible.
 */
export function PreviewChoice() {
  const { makePreviews, setMakePreviews } = useMigration()
  return (
    <div className="flex items-start gap-3 rounded-lg border border-line-soft bg-panel-soft px-4 py-3.25">
      <Checkbox
        aria-label="Create image previews"
        checked={makePreviews}
        onCheckedChange={(checked) => setMakePreviews(checked === true)}
      />
      <label className="grid gap-1 text-body leading-body">
        <span className="font-bold text-foreground">Create image previews</span>
        <span className="text-xs text-ink-faint">
          Small PNGs stored next to each photo, only for images under 20 MB.
          They go into one extra block together (
          {formatBytes(SIA_OPTIMAL_DATA_BYTES)}), so a two-preview import no
          longer costs two blocks. Your Sia app makes its own thumbnails, so
          this is optional.
        </span>
      </label>
    </div>
  )
}
