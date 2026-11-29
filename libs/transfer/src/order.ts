/**
 * One ordering for a list of names or ids.
 *
 * Two sorts in this package compare strings, and a third copy would be a place
 * for one of them to start ordering differently from the others.
 */
export function compareText(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}
