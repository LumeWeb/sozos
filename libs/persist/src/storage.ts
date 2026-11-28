import { createStorage, type Storage } from 'unstorage'

/**
 * What a transfer record is stored in: IndexedDB under this app's prefix in
 * `browser`, a directory beside the process in `node`, memory in `test`.
 *
 * All three expose the same key API, so no module above this one knows which it has.
 */
/** The namespace this app's records sit under in a store the origin shares. */
const NAMESPACE = 'sozos'
/** The IndexedDB driver appends a colon to `base`, so this is the prefix it writes. */
const KEY_PREFIX = `${NAMESPACE}:`

/** Keys this app holds in the shared store, with the driver's prefix removed. */
export function appKeys(raw: readonly unknown[]): string[] {
  return raw
    .filter(
      (key): key is string =>
        typeof key === 'string' && key.startsWith(KEY_PREFIX)
    )
    .map((key) => key.slice(KEY_PREFIX.length))
}

export async function createTransferStorage(
  env: 'browser' | 'node' | 'test'
): Promise<Storage> {
  switch (env) {
    case 'browser': {
      const { default: indexedDbDriver } =
        await import('unstorage/drivers/indexedb')
      const driver = indexedDbDriver({ base: NAMESPACE })
      // This driver prefixes writes but returns raw keys and clears its entire
      // IndexedDB store. Strip only this app's prefix, and clear only keys that
      // carry it: a neighbouring app on the same origin keeps its data.
      const keys = async () => appKeys(await driver.getKeys('', {}))
      return createStorage({
        driver: {
          ...driver,
          getKeys: keys,
          async clear() {
            // One key at a time: this app's keys share a store with anything
            // else on the origin, so clearing goes key by key.
            for (const key of await keys()) {
              // oxlint-disable-next-line no-await-in-loop
              await driver.removeItem!(key, {})
            }
          }
        }
      })
    }
    case 'node': {
      const { default: fsDriver } = await import('unstorage/drivers/fs')
      return createStorage({ driver: fsDriver({ base: './.sozos-storage' }) })
    }
    case 'test': {
      const { default: memoryDriver } = await import('unstorage/drivers/memory')
      return createStorage({ driver: memoryDriver() })
    }
  }
}
