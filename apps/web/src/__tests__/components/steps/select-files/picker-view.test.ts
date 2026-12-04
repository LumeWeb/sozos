import { expect, it } from 'vitest'
import type { FileResource } from '@sozos/contracts'
import {
  PickerState,
  pickerView
} from '@/components/steps/select-files/picker-view'

/**
 * The eight bodies, and which one wins when two could apply.
 *
 * Precedence is the whole content of this function: a search outranks the
 * listing it was typed over, and a refusal from the drive outranks a root that
 * has no items. Each case names the state it lands in and nothing else.
 */

const file = (id: string): FileResource => ({
  id,
  name: id,
  path: `/${id}`,
  size: 1024 as FileResource['size'],
  modifiedTime: 1,
  mimeType: 'text/plain',
  parentId: 'root'
})

const quiet = { query: '', search: null, rootError: false, root: undefined }

it('shows the listing once the drive has answered', () => {
  expect(pickerView({ ...quiet, root: [file('a')] })).toEqual({
    state: PickerState.Listing
  })
})

it('says the drive is still answering while the root is unknown', () => {
  expect(pickerView({ ...quiet, root: undefined })).toEqual({
    state: PickerState.Loading
  })
})

it('reports the drive refusing above an empty root', () => {
  expect(pickerView({ ...quiet, rootError: true, root: [] })).toEqual({
    state: PickerState.RootFailed
  })
})

it('says the drive holds nothing when the root is empty', () => {
  expect(pickerView({ ...quiet, root: [] })).toEqual({
    state: PickerState.NothingHere
  })
})

it('shows the matches a search found', () => {
  expect(
    pickerView({
      ...quiet,
      query: 'ap',
      search: { query: 'ap', provider: null, files: [file('a')] }
    })
  ).toEqual({ state: PickerState.Matches, files: [file('a')] })
})

it('says there are no matches when the search found nothing', () => {
  expect(
    pickerView({
      ...quiet,
      query: 'ap',
      search: { query: 'ap', provider: null, files: [] }
    })
  ).toEqual({ state: PickerState.NoMatches })
})

it('reads as searching until an answer for this text arrives', () => {
  expect(
    pickerView({
      ...quiet,
      query: 'app',
      search: { query: 'ap', provider: null, files: [] }
    })
  ).toEqual({ state: PickerState.Searching })
  expect(pickerView({ ...quiet, query: 'app' })).toEqual({
    state: PickerState.Searching
  })
})

it('reports a search that failed with its own reason', () => {
  expect(
    pickerView({
      ...quiet,
      root: [],
      query: 'ap',
      search: { query: 'ap', provider: null, files: [], error: 'too many' }
    })
  ).toEqual({ state: PickerState.SearchFailed, error: 'too many' })
})

it('puts a search above the listing it was typed over', () => {
  expect(
    pickerView({
      query: 'ap',
      search: { query: 'ap', provider: null, files: [file('a')] },
      rootError: true,
      root: [file('b')]
    })
  ).toEqual({ state: PickerState.Matches, files: [file('a')] })
})
