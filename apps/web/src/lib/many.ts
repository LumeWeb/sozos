/**
 * A count and the words that agree with it.
 *
 * Every sentence in this app that prints a number of files, blocks or choices
 * chooses between two spellings, and a screen that said "1 files" is the defect
 * that follows from each one choosing for itself. `plural` is the rule; `many`
 * is its regular case, for a noun whose plural is the noun and an `s`.
 *
 * `one` and `other` are whole phrases rather than nouns, because English puts
 * the verb inside the phrase: "1 importable file is selected" against "2
 * importable files are selected".
 */
export function plural(count: number, one: string, other: string): string {
  // Grouped above a thousand: a review of thousands is read as a number a person
  // compares with another number, and `4812` is counted digit by digit.
  return `${count.toLocaleString()} ${count === 1 ? one : other}`
}

/** A count and its noun, agreeing in number. */
export function many(count: number, noun: string): string {
  return plural(count, noun, `${noun}s`)
}
