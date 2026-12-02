import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it } from 'vitest'
import type { Storage } from 'unstorage'
import { createTransferStorage } from '../storage'
import {
  confirmedCopiesKey,
  confirmedCopyHistory,
  parseConfirmedCopies,
  recordConfirmedCopies,
  type ConfirmedCopy
} from '../confirmed-copies.js'

const source = {
  adapter: 'dropbox',
  deployment: 'https://fixture.invalid',
  principal: 'owner',
  namespace: 'home',
  root: 'root'
}
const destination = {
  ...source,
  adapter: 'sia-storage',
  principal: 'sia-owner'
}

const copy = (
  fileId: string,
  overrides: Partial<ConfirmedCopy> = {}
): ConfirmedCopy => ({
  fileId,
  path: `/${fileId}.pdf`,
  size: 10,
  modifiedTime: 1,
  revision: 'rev1',
  converted: false,
  confirmedAt: 10,
  ...overrides
})

async function fixture(): Promise<Storage> {
  return createTransferStorage('test')
}

it('answers only for the account pair it was recorded between', async () => {
  const storage = await fixture()
  await recordConfirmedCopies(storage, {
    source,
    destination,
    copies: [copy('a')]
  })
  expect([
    ...(await confirmedCopyHistory(storage, source, destination)).keys()
  ]).toEqual(['a'])
  expect(
    (
      await confirmedCopyHistory(storage, source, {
        ...destination,
        principal: 'someone-else'
      })
    ).size
  ).toBe(0)
  expect(
    (
      await confirmedCopyHistory(
        storage,
        { ...source, principal: 'someone-else' },
        destination
      )
    ).size
  ).toBe(0)
  // A different pair is stored at its own key, so recording one cannot overwrite another.
  await recordConfirmedCopies(storage, {
    source,
    destination: { ...destination, principal: 'second-sia-account' },
    copies: [copy('b')]
  })
  expect([
    ...(await confirmedCopyHistory(storage, source, destination)).keys()
  ]).toEqual(['a'])
  await storage.dispose()
})

it('keeps one entry per file and lets the later confirmation win', async () => {
  const storage = await fixture()
  await recordConfirmedCopies(storage, {
    source,
    destination,
    copies: [copy('a', { revision: 'rev1' })]
  })
  await recordConfirmedCopies(storage, {
    source,
    destination,
    copies: [copy('a', { revision: 'rev2', confirmedAt: 20 }), copy('b')]
  })
  const history = await confirmedCopyHistory(storage, source, destination)
  expect(history.get('a')).toMatchObject({ revision: 'rev2', confirmedAt: 20 })
  expect(history.get('b')).toMatchObject({ revision: 'rev1' })
  // An older observation never replaces a newer one, whatever order it arrives in.
  await recordConfirmedCopies(storage, {
    source,
    destination,
    copies: [copy('a', { revision: 'rev0', confirmedAt: 5 })]
  })
  expect(
    (await confirmedCopyHistory(storage, source, destination)).get('a')
  ).toMatchObject({
    revision: 'rev2'
  })
  await storage.dispose()
})

it('stores exactly the observations the check compares, and nothing else', async () => {
  const storage = await fixture()
  await recordConfirmedCopies(storage, {
    source: { ...source, unexpected: 'dropped' } as never,
    destination,
    copies: [copy('a')]
  })
  const stored = (await storage.getItem(
    confirmedCopiesKey(source, destination)
  )) as {
    source: Record<string, unknown>
    copies: Record<string, unknown>[]
  }
  expect(Object.keys(stored.source).sort()).toEqual(
    ['adapter', 'deployment', 'namespace', 'principal', 'root'].sort()
  )
  expect(Object.keys(stored.copies[0]!).sort()).toEqual(
    [
      'confirmedAt',
      'converted',
      'fileId',
      'modifiedTime',
      'path',
      'revision',
      'size'
    ].sort()
  )
  await storage.dispose()
})

it('treats an unreadable ledger as no history instead of failing the check', async () => {
  const storage = await fixture()
  const key = confirmedCopiesKey(source, destination)
  for (const corrupt of [
    { version: 2, source, destination, copies: [] },
    { version: 1, source, destination, copies: [{ fileId: 'a', path: '/a' }] },
    { version: 1, source: { ...source, adapter: '' }, destination, copies: [] },
    {
      version: 1,
      source,
      destination: { ...destination, extra: 'x' },
      copies: []
    },
    'not a record'
  ]) {
    // oxlint-disable-next-line no-await-in-loop
    await storage.setItem(key, corrupt)
    expect(
      // oxlint-disable-next-line no-await-in-loop
      (await confirmedCopyHistory(storage, source, destination)).size
    ).toBe(0)
    expect(() => parseConfirmedCopies(corrupt)).toThrow(/confirmed-copy/i)
  }
  // The next real write repairs the record.
  await recordConfirmedCopies(storage, {
    source,
    destination,
    copies: [copy('a')]
  })
  expect([
    ...(await confirmedCopyHistory(storage, source, destination)).keys()
  ]).toEqual(['a'])
  await storage.dispose()
})

it('bounds the ledger by keeping the newest confirmations', async () => {
  const storage = await fixture()
  await recordConfirmedCopies(storage, {
    source,
    destination,
    copies: Array.from({ length: 20_002 }, (_, index) =>
      copy(`file-${index}`, { confirmedAt: index })
    )
  })
  const stored = (await storage.getItem(
    confirmedCopiesKey(source, destination)
  )) as {
    copies: ConfirmedCopy[]
  }
  expect(stored.copies).toHaveLength(20_000)
  expect(stored.copies[0]!.fileId).toBe('file-20001')
  expect(stored.copies.at(-1)!.fileId).toBe('file-2')
  await storage.dispose()
})

afterEach(() => {
  resetSync()
})

it('records a ledger it had to ignore, instead of answering "no history"', async () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  const storage = await fixture()
  await storage.setItem(confirmedCopiesKey(source, destination), 'not a record')

  expect((await confirmedCopyHistory(storage, source, destination)).size).toBe(
    0
  )

  expect(logs.records).toHaveLength(1)
  logs.assertLogged({
    category: 'sozos.persist',
    level: 'warning',
    properties: { records: 'confirmed copies' }
  })
  await storage.dispose()
})
