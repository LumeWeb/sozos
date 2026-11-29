import { useCallback, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { previewsEnabled, setPreviewsEnabled } from '@/lib/preview-preference'
import type { PreviewStates } from '@/lib/thumbnail-jobs'

export interface PreviewsSlice {
  previewStates: PreviewStates
  setPreviewStates: Dispatch<SetStateAction<PreviewStates>>
  /** Previews are a destination option, off until asked for. */
  makePreviews: boolean
  setMakePreviews: (enabled: boolean) => void
}

/**
 * The preview job states and the destination's preview choice.
 *
 * The choice persists through the preview-preference record, which is also
 * what a run reads back, so a callback created before the choice was ticked
 * still sees it.
 */
export function usePreviews(): PreviewsSlice {
  const [previewStates, setPreviewStates] = useState<PreviewStates>({})
  const [makePreviews, setMakePreviewsState] = useState(() => previewsEnabled())
  const setMakePreviews = useCallback((enabled: boolean) => {
    setMakePreviewsState(enabled)
    setPreviewsEnabled(enabled)
  }, [])
  return { previewStates, setPreviewStates, makePreviews, setMakePreviews }
}
