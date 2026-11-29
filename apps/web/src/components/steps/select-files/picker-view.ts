import type { FileResource, ResourceEntry } from '@sozos/contracts'
import type { SearchResult } from './use-file-search'

/**
 * Which of the eight things the picker is showing.
 *
 * A search replaces the listing while it has an answer, and the drive has its
 * own four states: refused, still answering, empty, and a list. They are one
 * value here so the screen renders one of eight bodies and never nests them, and
 * so the precedence between them (a search outranks the listing, a refusal from
 * the drive outranks an empty root) is stated once, as an order.
 */
export enum PickerState {
  /** A search was typed and no answer for it has arrived. */
  Searching = 'searching',
  SearchFailed = 'search-failed',
  NoMatches = 'no-matches',
  Matches = 'matches',
  /** The drive refused the root listing. */
  RootFailed = 'root-failed',
  /** The drive has not answered about the root yet. */
  Loading = 'loading',
  NothingHere = 'nothing-here',
  Listing = 'listing'
}

/** The state, plus what that state has to show. */
export type PickerView =
  | { state: PickerState.Searching }
  | { state: PickerState.SearchFailed; error: string }
  | { state: PickerState.NoMatches }
  | { state: PickerState.Matches; files: FileResource[] }
  | { state: PickerState.RootFailed }
  | { state: PickerState.Loading }
  | { state: PickerState.NothingHere }
  | { state: PickerState.Listing }

export function pickerView(facts: {
  /** The search box's contents, trimmed. */
  query: string
  search: SearchResult | null
  rootError: boolean
  /** Undefined until the drive has answered about the root. */
  root: ResourceEntry[] | undefined
}): PickerView {
  if (facts.query) {
    // An answer for a different query is an answer about text nobody is looking
    // at any more, so it reads as still searching.
    if (!facts.search || facts.search.query !== facts.query)
      return { state: PickerState.Searching }
    if (facts.search.error)
      return { state: PickerState.SearchFailed, error: facts.search.error }
    if (!facts.search.files.length) return { state: PickerState.NoMatches }
    return { state: PickerState.Matches, files: facts.search.files }
  }
  if (facts.rootError) return { state: PickerState.RootFailed }
  if (!facts.root) return { state: PickerState.Loading }
  if (!facts.root.length) return { state: PickerState.NothingHere }
  return { state: PickerState.Listing }
}
