/** Native children retire before their SDK; app-access delays this disposer until writes drain. */
import type { AccessSession } from '@lumeweb/sia-app-access'
import { createPackedWriter } from '@sozos/sia-storage'
import type { OwnedPackedWriter } from '@sozos/sia-storage'

type PackedSdk = Parameters<typeof createPackedWriter>[0]

export function createPackedAccessSession(
  session: AccessSession<PackedSdk>
): AccessSession<OwnedPackedWriter>
export function createPackedAccessSession<Writer extends OwnedPackedWriter>(
  session: AccessSession<PackedSdk>,
  writer: Writer
): AccessSession<Writer>
export function createPackedAccessSession(
  session: AccessSession<PackedSdk>,
  owned?: OwnedPackedWriter
): AccessSession<OwnedPackedWriter> {
  const writer = owned ?? createPackedWriter(session.value)
  let disposed = false
  return {
    value: writer,
    exportAppKey: () => session.exportAppKey(),
    dispose() {
      if (disposed) return
      disposed = true
      const errors: unknown[] = []
      try {
        writer.dispose()
      } catch (error) {
        errors.push(error)
      }
      try {
        session.dispose()
      } catch (error) {
        errors.push(error)
      }
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1)
        throw new AggregateError(errors, 'Native session cleanup failed')
    }
  }
}
