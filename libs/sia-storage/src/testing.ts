/**
 * What a test harness needs from this library and a shipped build does not.
 *
 * `metadata` and `inventory` are internal to the writer: they describe how a
 * file is encoded and how a stored inventory is read back. A browser harness
 * standing in for a real remote application has to speak the same encoding and
 * read the same listing.
 */
export { encodeFileMetadata } from './metadata'
// The fixture decoder reads what a real app wrote, so a spec can assert on the
// metadata the browser actually produced.
export {
  decodeFileMetadata,
  hasCompleteFileMetadata
} from './__tests__/__fixtures__/sia-storage/fileMetadata'
export { scanSiaInventory, siaDisplayedPath } from './inventory'
