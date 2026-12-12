import { CloudRegistry } from '@sozos/cloud'
import { gdrivePlugin } from '@sozos/google-drive'
import { dropboxPlugin } from '@sozos/dropbox'
import { onedrivePlugin } from '@sozos/onedrive'
import { nextcloudPlugin } from '@sozos/nextcloud'
import { koofrPlugin } from '@sozos/koofr'
import { localFilesPlugin } from '@sozos/local-files'
import { SiaStorageWriter, siaStorageApplication } from '@sozos/sia-storage'
import { deviceLanes } from './lib/lanes'
import { activeMeter } from './lib/performance'
import { createTargetRegistry } from './target-registry'

export const cloudRegistry = new CloudRegistry()
// Checked against sia-storage-app/packages/core/src/config/index.ts APP_KEY.
// Only a writer or declaration carrying this ID is a selectable destination.
export const storageApplications = createTargetRegistry<SiaStorageWriter>({
  'sia-storage':
    'ac38d91cfb250d50820a0c658628662b8c2dcfc6a5f3fe4d5755eb0a7b67eeac'
})

export function registerAllPlugins() {
  if (cloudRegistry.listProviders().length === 0) {
    // A drive is registered under the one name it gives itself, so a key and a
    // name cannot drift apart the way two spellings of one drive did.
    for (const plugin of [
      gdrivePlugin,
      dropboxPlugin,
      onedrivePlugin,
      nextcloudPlugin,
      koofrPlugin,
      localFilesPlugin
    ])
      cloudRegistry.registerPlugin(plugin.name, plugin)
  }
  if (!storageApplications.has('sia-storage')) {
    storageApplications.register({
      ...siaStorageApplication,
      key: 'sia-storage',
      app: siaStorageApplication.create().getAppMeta(),
      access: { existing: true, create: true },
      // The run dispatches bins onto `deviceLanes().commits`, and the writer opens
      // one commit on each of those. A writer deriving its own count could open
      // fewer than the run asked for and hold the extra bins in the queue.
      create: () =>
        new SiaStorageWriter({
          rails: () => deviceLanes().commits,
          uploadSlabs: () => deviceLanes().slabDepth,
          // The writer records on this side and hands the worker only what it can
          // clone, so a measurement may be asked for after the writer exists.
          meter: () => activeMeter()
        })
    })
  }
}
