import { expect, it } from 'vitest'
import type { SavedImportRow } from '@/lib/saved-imports'
import {
  removalCopy,
  rowButtons,
  savedImportHeading,
  savedImportNote,
  RemovalAction,
  type Removal
} from '@/lib/saved-imports/copy'

/**
 * One record, the states it can be in, and what each one says.
 *
 * Each case is stated against the sentence it produces, so a branch that stops
 * being reachable fails here.
 */

function row(overrides: Partial<SavedImportRow> = {}): SavedImportRow {
  return {
    id: 'job-0',
    savedAt: 1,
    source: 'Dropbox',
    fileCount: 4,
    confirmed: 0,
    unreadable: 0,
    holds: 'files',
    progress: 'stopped',
    removal: { kind: 'none', why: 'unresolved-file' },
    canResume: true,
    reason: null,
    ...overrides
  }
}

it('heads each record with what it is', () => {
  expect(savedImportHeading(row({ progress: null }))).toBe(
    'A record Sozos can’t read'
  )
  expect(
    savedImportHeading(
      row({
        holds: 'objects',
        progress: 'complete',
        removal: { kind: 'discard' }
      })
    )
  ).toBe('A record Sozos can’t resume')
  expect(
    savedImportHeading(
      row({
        holds: 'objects',
        progress: 'stopped',
        removal: { kind: 'discard' }
      })
    )
  ).toBe('A copy of stored objects stopped part-way')
  expect(savedImportHeading(row({ progress: 'previews-unresolved' }))).toBe(
    'Preview results need checking'
  )
  expect(savedImportHeading(row({ progress: 'unclear' }))).toBe(
    'A copy needs checking'
  )
  expect(savedImportHeading(row({ progress: 'previews-pending' }))).toBe(
    'Image previews still waiting'
  )
  expect(savedImportHeading(row({ progress: 'stopped' }))).toBe(
    'Import stopped part-way'
  )
  // A finished review that confirmed nothing leaves the import incomplete.
  expect(savedImportHeading(row({ progress: 'complete', confirmed: 0 }))).toBe(
    'Review finished'
  )
  expect(savedImportHeading(row({ progress: 'complete', confirmed: 4 }))).toBe(
    'Import complete'
  )
  // A record that lists no files never had anything to confirm.
  expect(
    savedImportHeading(
      row({ progress: 'complete', confirmed: 0, fileCount: 0 })
    )
  ).toBe('Import complete')
})

it('says what an unreadable record cannot tell you, and why', () => {
  const reason = 'Unexpected token in record'
  expect(
    savedImportNote(
      row({ progress: null, reason, removal: { kind: 'discard' } })
    )
  ).toEqual([
    'Sozos can’t read this record, so it can’t check whether a file was left unfinished. It can be removed from this browser; nothing in Sia or your drive changes.',
    `Reason: ${reason}`
  ])
  // A record that reads and could not be described is not offered for removal, so
  // the note does not promise one.
  expect(
    savedImportNote(
      row({
        progress: null,
        reason,
        removal: { kind: 'none', why: 'undescribed' }
      })
    )
  ).toEqual([
    'Sozos could not describe this record this time. Reload the saved imports to read it again; nothing in Sia or your drive changes.',
    `Reason: ${reason}`
  ])
  // No reason recorded leaves one paragraph.
  expect(savedImportNote(row({ progress: null }))).toHaveLength(1)
})

it('describes a record it can read but cannot resume, without calling it unreadable', () => {
  expect(
    savedImportNote(
      row({
        holds: 'objects',
        progress: 'complete',
        removal: { kind: 'discard' }
      })
    )
  ).toEqual([
    'This record points at objects the destination already holds rather than copying files, so there is nothing here to resume. It can be removed from this browser; nothing in Sia or your drive changes.'
  ])
  // The record was read, so the sentence that says it could not be read is gone.
  expect(
    savedImportNote(
      row({
        holds: 'objects',
        progress: 'complete',
        removal: { kind: 'discard' }
      })
    )[0]
  ).not.toMatch(/can’t read this record/)
  // An unfinished copy of stored objects is not a record with nothing at stake.
  expect(
    savedImportNote(
      row({
        holds: 'objects',
        progress: 'stopped',
        removal: { kind: 'discard' }
      })
    )[0]
  ).toContain('removes the only list of what is left')
})

it('offers a removal that says what it removes, whatever the record holds', () => {
  const objects = (progress: 'complete' | 'stopped') =>
    row({ holds: 'objects', progress, removal: { kind: 'discard' } })
  expect(rowButtons(objects('complete')).at(-1)).toMatchObject({
    action: RemovalAction.Discard,
    label: 'Remove record'
  })
  expect(removalCopy(RemovalAction.Discard, objects('complete'))).toEqual({
    title: 'Remove this record?',
    body: [
      'This record lists objects the destination already holds, so it holds no unfinished file to check.',
      'Nothing in Sia or your cloud drive is deleted or changed.'
    ],
    confirm: 'Remove record'
  })
  // A copy that stopped part-way says what removing it would take away.
  expect(
    removalCopy(RemovalAction.Discard, objects('stopped')).body[0]
  ).toContain('may not have pinned')
  // A record nobody could read still says that, and only that.
  expect(
    rowButtons(row({ progress: null, removal: { kind: 'discard' } })).at(-1)
      ?.label
  ).toBe('Remove unreadable record')
  expect(
    removalCopy(RemovalAction.Discard, row({ progress: null })).title
  ).toBe('Remove this unreadable record?')
})

it('explains a stopped import by what is actually blocking it', () => {
  // Cancellable, with files already in Sia: the count is the sentence.
  expect(
    savedImportNote(row({ removal: { kind: 'cancel' }, confirmed: 2 }))
  ).toEqual([
    '2 of 4 files are already confirmed in Sia. The rest never started.'
  ])
  expect(
    savedImportNote(row({ removal: { kind: 'cancel' }, confirmed: 0 }))
  ).toEqual(['No files here were written yet.'])
  expect(
    savedImportNote(
      row({ removal: { kind: 'none', why: 'preview-checking' } })
    )[0]
  ).toContain('still needs checking')
  expect(
    savedImportNote(
      row({ removal: { kind: 'none', why: 'unreadable-preview' } })
    )[0]
  ).toContain('can’t read a preview record')
  // A file may have been written: the record stays, and the row says why.
  expect(
    savedImportNote(
      row({ removal: { kind: 'none', why: 'unresolved-file' } })
    )[0]
  ).toContain('may have been written')
})

it('leaves a finished record with nothing to explain', () => {
  expect(savedImportNote(row({ progress: 'complete' }))).toEqual([])
  expect(savedImportNote(row({ progress: 'previews-pending' }))).toEqual([])
})

it('offers only the actions the record allows, resume first', () => {
  expect(rowButtons(row()).map((button) => button.action)).toEqual(['resume'])
  expect(
    rowButtons(
      row({ progress: 'previews-pending', removal: { kind: 'forget' } })
    ).map((button) => button.label)
  ).toEqual(['Continue previews', 'Forget local record'])
  // A record nobody can act on offers no buttons at all.
  expect(
    rowButtons(
      row({ canResume: false, removal: { kind: 'none', why: 'check-results' } })
    )
  ).toEqual([])
  expect(
    rowButtons(
      row({
        removal: { kind: 'discard' },
        canResume: false
      })
    )[0]?.ariaLabel
  ).toBe('Remove job-0')
})

it('says what each removal would cost before it happens', () => {
  const actions: Removal[] = [
    RemovalAction.Cancel,
    RemovalAction.Discard,
    RemovalAction.Forget
  ]
  for (const action of actions) {
    const copy = removalCopy(action, row({ confirmed: 2, fileCount: 4 }))
    // A title, at least one paragraph, and a confirm that repeats the action.
    expect(copy.title.length).toBeGreaterThan(0)
    expect(copy.body.length).toBeGreaterThan(0)
    expect(copy.confirm.length).toBeGreaterThan(0)
  }
  // Cancelling names the confirmed copies; that is the whole risk of it.
  expect(
    removalCopy(RemovalAction.Cancel, row({ confirmed: 2, fileCount: 4 }))
      .body[0]
  ).toBe(
    '2 of 4 files are already confirmed in Sia, and the rest never started. Sozos will check again before cancelling.'
  )
  expect(removalCopy(RemovalAction.Cancel, row({ confirmed: 0 })).body[0]).toBe(
    'This record shows no file writes started. Sozos will check again before cancelling.'
  )
  // Forgetting is the only one that costs the change hints later imports use.
  expect(removalCopy(RemovalAction.Forget, row()).body[1]).toContain(
    'spot changes'
  )
})
