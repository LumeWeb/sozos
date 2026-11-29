import type { PackedMetadataDraft } from '@sozos/contracts'
import type { ByteSize } from '@sozos/contracts'

export const draft: PackedMetadataDraft = {
  id: 'controlled-file',
  name: 'file.bin',
  type: 'application/octet-stream',
  directory: '',
  size: 1 as ByteSize,
  createdAt: 1,
  updatedAt: 2
}
