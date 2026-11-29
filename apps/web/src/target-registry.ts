import type { AppMetadata, FileWriter, SiaPackedWriter } from '@sozos/contracts'

export type TargetWriter = FileWriter & {
  getAppMeta(): AppMetadata
  initialize(session: SiaPackedWriter): Promise<void>
}
/** The two ways a storage account is reached: one that already exists, or a new one. */
export enum AccountMode {
  Existing = 'existing',
  Create = 'create'
}
export interface TargetPlugin<Writer extends TargetWriter = TargetWriter> {
  key: string
  app: AppMetadata
  access: { existing: boolean; create: boolean }
  create(): Writer
}
export interface RegisteredTarget<Writer extends TargetWriter = TargetWriter> {
  readonly key: string
  readonly app: AppMetadata
  readonly modes: readonly AccountMode[]
  create(): Writer
}

function validMetadata(app: AppMetadata | undefined): app is AppMetadata {
  if (
    !app ||
    !(app.id instanceof Uint8Array) ||
    app.id.length !== 32 ||
    app.id.every((byte) => byte === 0)
  )
    return false
  if (!app.name?.trim() || !app.description?.trim()) return false
  try {
    const url = new URL(app.serviceUrl)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

function sameApp(a: AppMetadata, b: AppMetadata): boolean {
  return (
    validMetadata(a) &&
    a.name === b.name &&
    a.description === b.description &&
    a.serviceUrl === b.serviceUrl &&
    a.callbackUrl === b.callbackUrl &&
    a.logoUrl === b.logoUrl &&
    a.id.length === b.id.length &&
    a.id.every((byte, index) => byte === b.id[index])
  )
}

export function createTargetRegistry<
  Writer extends TargetWriter = TargetWriter
>(verifiedIds: Readonly<Record<string, string>>) {
  const approved = new Map(
    Object.entries(verifiedIds).map(([key, id]) => [key, id.toLowerCase()])
  )
  const entries = new Map<string, RegisteredTarget<Writer>>()
  return {
    get size() {
      return entries.size
    },
    has(key: string) {
      return entries.has(key)
    },
    get(key: string): RegisteredTarget<Writer> | undefined {
      const entry = entries.get(key)
      if (!entry) return undefined
      return {
        ...entry,
        app: structuredClone(entry.app),
        modes: [...entry.modes]
      }
    },
    list(): RegisteredTarget<Writer>[] {
      return [...entries.keys()].map((key) => this.get(key)!)
    },
    register(plugin: TargetPlugin<Writer>): void {
      if (!plugin.key?.trim() || entries.has(plugin.key))
        throw new Error('Target key must be unique and nonempty')
      if (typeof plugin.create !== 'function')
        throw new Error('Target writer factory required')
      const modes: AccountMode[] = []
      if (plugin.access?.existing === true) modes.push(AccountMode.Existing)
      if (plugin.access?.create === true) modes.push(AccountMode.Create)
      if (!modes.length) throw new Error('Target must declare an identity mode')
      if (!validMetadata(plugin.app))
        throw new Error(
          'Target requires a verified 32-byte application ID and HTTPS metadata'
        )
      const expected = approved.get(plugin.key)
      const declared = Array.from(plugin.app.id, (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('')
      if (
        !expected ||
        !/^[0-9a-f]{64}$/.test(expected) ||
        declared !== expected
      )
        throw new Error('Target declares an unverified application ID')
      const metadata = plugin.create().getAppMeta()
      if (!sameApp(metadata, plugin.app))
        throw new Error(
          'Target application identity changed since registration'
        )
      const app = structuredClone(plugin.app)
      entries.set(plugin.key, {
        key: plugin.key,
        app,
        modes,
        create() {
          const writer = plugin.create()
          if (!sameApp(writer.getAppMeta(), app))
            throw new Error(
              'Target application identity changed since registration'
            )
          return writer
        }
      })
    }
  }
}
