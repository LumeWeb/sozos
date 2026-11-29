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
    const one = facts.blocked === 1
    return {
      title: one
        ? 'Finish without the file nobody could confirm?'
        : `Finish without the ${many(facts.blocked, 'file')} nobody could confirm?`,
      body: [
        // An unconfirmed write may have landed, so the sentence says what is
        // known — nobody could confirm it — and never that it was not copied.
        `${many(facts.blocked, 'file')} could not be confirmed as copied. Check ${one ? 'it' : 'them'} in your Sia app before another attempt.`,
        ...landedCopy(facts),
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
  return {
    title: 'Mark this import finished?',
    body: [...landedCopy(facts), KEEPS]
  }
}

/**
 * What the files that did not need a decision did.
 *
 * Empty for a plan where nothing landed and nothing was skipped: there the blocked
 * sentence is the whole account, and a clause about zero files would answer a
 * question the person did not ask.
 */
function landedCopy(facts: { completed: number; skipped: number }): string[] {
  if (facts.completed > 0) {
    const skipped = facts.skipped ? ` and ${facts.skipped} skipped` : ''
    return [
      `${many(facts.completed, 'file')} completed${skipped}. Nothing remains to copy. Your file history stays saved in this browser.`
    ]
  }
  if (facts.skipped > 0)
    return [
      `Your skip choices for ${many(facts.skipped, 'file')} stay saved in this browser.`
    ]
  return []
}
