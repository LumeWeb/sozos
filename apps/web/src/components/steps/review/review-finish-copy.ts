import { many } from '@/lib/many'

/**
 * The question that ends a review, and why it is worth asking.
 *
 * Finishing hides the reminder to resume, so the person is told which situation
 * they are in before they agree: an import where some files landed, or one
 * where every file was skipped and nothing was copied at all. Both are a
 * finished review and both hide the same reminder.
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
}): FinishCopy {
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
