import { many } from '@/lib/many'

/**
 * The question that ends a review, and why it is worth asking.
 *
 * Finishing hides the reminder to resume, so the person is told which situation
 * they are in before they agree: an import where some files landed, one where
 * every file was skipped and nothing was copied, or one whose remaining files
 * nobody could confirm. All three are a finished review and all three hide the
 * same reminder; the blocked case is named first because a copy in an unknown
 * state is what the person has to go and look at.
 */
export interface FinishCopy {
  title: string
  /** One paragraph per entry, so a caller renders sentences and not markup. */
  body: string[]
}

const KEEPS =
  'Finishing hides the reminder to resume this import. No files will be uploaded or deleted.'

export function finishCopy(facts: {
  completed: number
  skipped: number
  /** Files the destination never confirmed, so nobody can say they were written. */
  blocked: number
}): FinishCopy {
  if (facts.blocked > 0) {
    const files = many(facts.blocked, 'file')
    const one = facts.blocked === 1
    return {
      title: 'Finish with files nobody could confirm?',
      body: [
        `${files} could not be confirmed, so ${one ? 'it was' : 'they were'} not copied. Check ${one ? 'it' : 'them'} in your Sia app before another attempt.`,
        KEEPS
      ]
    }
  }
  if (facts.completed === 0)
    return {
      title: 'Finish without copying files?',
      body: [
        `You skipped ${many(facts.skipped, 'file')}, so nothing will be copied. Your skip choices stay saved in this browser.`,
        KEEPS
      ]
    }
  const skipped = facts.skipped ? ` and ${facts.skipped} skipped` : ''
  return {
    title: 'Mark this import finished?',
    body: [
      `${many(facts.completed, 'file')} completed${skipped}. Nothing remains to copy. Your file history stays saved in this browser.`,
      KEEPS
    ]
  }
}
