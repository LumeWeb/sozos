import { many, plural } from '@/lib/many'

/**
 * Which review this is, and what each one says.
 *
 * A review is one of three: a fresh selection, a saved import, or the previews
 * of a saved import. The screen asks that question once, here, and every place
 * that needs an answer (the title, the start button, the confirmation) reads it
 * from this table.
 */

/** Which of the three reviews the screen is showing. */
export enum ReviewMode {
  Fresh = 'fresh',
  Resume = 'resume',
  Previews = 'previews'
}

/** The heading, the press that ends the review, and what that press asks. */
export interface ReviewModeCopy {
  title: string
  start: string
  confirmTitle: string
}

export function reviewMode(facts: {
  isResuming: boolean
  isPreviewResuming: boolean
}): ReviewMode {
  if (!facts.isResuming) return ReviewMode.Fresh
  return facts.isPreviewResuming ? ReviewMode.Previews : ReviewMode.Resume
}

export const REVIEW_MODE_COPY: Record<ReviewMode, ReviewModeCopy> = {
  [ReviewMode.Fresh]: {
    title: 'Check before importing.',
    start: 'Start import',
    confirmTitle: 'Start importing?'
  },
  [ReviewMode.Resume]: {
    title: 'Review your saved import.',
    start: 'Continue saved import',
    confirmTitle: 'Resume your saved import?'
  },
  [ReviewMode.Previews]: {
    title: 'Continue your saved previews.',
    start: 'Continue previews',
    confirmTitle: 'Continue making previews?'
  }
}

/**
 * What the confirmation says will happen.
 *
 * A preview resume writes no original, so it says what it will make. This is
 * the last sentence a person reads before the first block, so it is the sentence
 * for the mode.
 */
export function startConfirmBody(
  mode: ReviewMode,
  facts: { pending: number; destination: string; replacing?: number }
): string[] {
  if (mode === ReviewMode.Previews)
    return [
      'Only eligible image previews will be created. Already confirmed originals and uncertain previews will not be copied again.'
    ]
  const noun = mode === ReviewMode.Resume ? 'pending file' : 'file'
  const replacing = facts.replacing ?? 0
  return [
    `${many(facts.pending, noun)} will be copied into ${facts.destination}.`,
    ...(replacing > 0
      ? [
          `${plural(replacing, 'of them replaces', 'of them replace')} a file your app already holds. Older versions stay.`
        ]
      : []),
    'Your originals remain in the old drive. Keep this tab open.'
  ]
}

/**
 * What the press that ends the review says it will do.
 *
 * The verb is the mode's, because a resume and a fresh import are different presses;
 * the number is the review's, because a press that writes four thousand files should
 * not read the same as one that writes four.
 */
export function startLabel(
  verb: string,
  counts: { copy: number; replace: number; version: number }
): string {
  // Every file the run writes: a version is a write like any other, so leaving it
  // out would have the press promise fewer files than the confirmation does.
  const written = counts.copy + counts.replace + counts.version
  if (written === 0) return verb
  const copied = many(written, 'file')
  return counts.replace > 0
    ? `${verb} · ${copied}, ${counts.replace} replaced`
    : `${verb} · ${copied}`
}

/**
 * Whether the press that ends the review is refused.
 *
 * A preview resume writes no original, so an empty runnable list leaves the start
 * open there and refuses it on a fresh plan.
 */
export function startBlocked(
  mode: ReviewMode,
  facts: {
    ready: boolean
    running: boolean
    pending: number
    /** Conflicts nobody has answered: a run cannot choose for the person. */
    unanswered?: number
  }
): boolean {
  return (
    !facts.ready ||
    facts.running ||
    (facts.unanswered ?? 0) > 0 ||
    (mode !== ReviewMode.Previews && facts.pending === 0)
  )
}
