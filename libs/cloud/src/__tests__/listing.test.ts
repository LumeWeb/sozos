import { afterEach, describe, expect, it } from 'vitest'

afterEach(() => {
  resetSync()
})
import { configureSync, getLogger, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import type { FileResource, FolderResource } from '@sozos/contracts'
import { asRead, asSent, logListing, logListingEnd } from '../listing'

function file(overrides: Partial<FileResource> = {}): FileResource {
  return {
    id: 'f1',
    name: 'report.xlsx',
    path: 'report.xlsx',
    size: 1024 as FileResource['size'],
    modifiedTime: Date.parse('2025-01-01T00:00:00Z'),
    mimeType: 'text/plain',
    parentId: 'root',
    ...overrides
  }
}

function folder(): FolderResource {
  return { id: 'd1', name: 'Plans', path: 'Plans', parentId: 'root' }
}

describe('a listing answer printed beside what was read from it', () => {
  it('keeps a length that arrived as text apart from the one that was read', () => {
    // A drive that answers `"1024"` and a mapping that settles 1024 read the same
    // on screen, so the answer keeps the quotes it arrived with.
    expect(asSent({ name: 'report.xlsx', size: '1024' })).toBe(
      'name="report.xlsx" size="1024"'
    )
    expect(asRead(file())).toContain('size=1024')
  })

  it('says a field the drive left out instead of dropping it', () => {
    expect(asSent({ name: 'a.txt', size: undefined, md5Checksum: null })).toBe(
      'name="a.txt" size=undefined md5Checksum=null'
    )
  })

  it('reads a folder as a folder, with no length read for it', () => {
    expect(asRead(folder())).toBe(
      'kind="folder" id="d1" name="Plans" path="Plans"'
    )
  })

  it('costs nothing when nobody is tracing the listing', () => {
    // The default level is a warning, and a listing is a page of entries: the
    // strings this record would hold must not be built to be thrown away.
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'warning', sinks: ['logs'] }
      ]
    })
    let reads = 0
    const source = {
      get name() {
        reads++
        return 'a.txt'
      }
    }

    logListing(getLogger(['sozos', 'cloud', 'test']), source, file())

    expect(reads).toBe(0)
    expect(logs.filter({ category: 'sozos.cloud.test' })).toHaveLength(0)
  })

  it('prints the answer and the reading on one record', () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
      ]
    })
    logListing(
      getLogger(['sozos', 'cloud', 'test']),
      { name: 'report.xlsx', size: '1024' },
      file()
    )

    logs.assertLogged({
      category: 'sozos.cloud.test',
      level: 'debug',
      message: /the drive answered/,
      properties: { source: 'name="report.xlsx" size="1024"' }
    })
    expect(
      logs.filter({ category: 'sozos.cloud.test' })[0]?.properties.read
    ).toContain('size=1024')
  })
})

describe('the end of a listing', () => {
  it('says the drive answered nothing, so an empty folder is not a silent one', () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'info', sinks: ['logs'] }
      ]
    })
    logListingEnd(getLogger(['sozos', 'cloud', 'test']), 'aDrive', {
      asked: "'root' in parents",
      pages: 1,
      answered: 0,
      sent: 0
    })
    logs.assertLogged({
      category: 'sozos.cloud.test',
      level: 'info',
      message: /and ended: 0 entries answered, 0 sent on/,
      properties: { answered: 0, sent: 0, pages: '1 page' }
    })
  })

  it('keeps the entries the drive answered apart from the ones sent on', () => {
    const logs = createLogRecorder()
    configureSync({
      sinks: { logs: logs.sink },
      loggers: [
        { category: ['logtape', 'meta'], sinks: [] },
        { category: ['sozos'], lowestLevel: 'info', sinks: ['logs'] }
      ]
    })
    logListingEnd(getLogger(['sozos', 'cloud', 'test']), 'aDrive', {
      asked: "'root' in parents",
      pages: 3,
      answered: 5,
      sent: 2
    })
    logs.assertLogged({
      category: 'sozos.cloud.test',
      level: 'info',
      properties: { answered: 5, sent: 2, pages: '3 pages' }
    })
  })
})
