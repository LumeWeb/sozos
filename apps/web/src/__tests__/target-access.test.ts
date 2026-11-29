import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountMode } from '@/target-registry'
import type { AppMetadata, SiaPackedWriter } from '@sozos/contracts'
import type { SiaTransport, RegistrationOptions } from '@sozos/sia-worker'
import { createTargetRegistry } from '@/target-registry'
import { createTargetAccess } from '@/target-access'

const app: AppMetadata = {
  id: Uint8Array.from({ length: 32 }, (_, index) => index + 1),
  name: 'A registered app',
  description: 'File imports',
  serviceUrl: 'https://files.example'
}
const writer = {
  getAppMeta: () => app,
  initialize: vi.fn(async (_session: SiaPackedWriter) => {}),
  describe: async () => ({
    adapter: 'sia',
    deployment: 'host',
    principal: 'person',
    namespace: 'files',
    root: '/'
  }),
  writeFile: async (path: string) => ({ success: true, path })
}
const verifiedId = Array.from(app.id, (byte) =>
  byte.toString(16).padStart(2, '0')
).join('')
function target(modes: { existing: boolean; create: boolean }) {
  const registry = createTargetRegistry({ files: verifiedId })
  registry.register({ key: 'files', app, access: modes, create: () => writer })
  return registry.get('files')!
}
function transport() {
  return {
    initSia: vi.fn(async () => {}),
    generateRecoveryPhrase: vi.fn(async () => 'sample recovery words'),
    connect: vi.fn(
      async (_app: AppMetadata, _options?: RegistrationOptions) =>
        'https://provider.example/approve'
    ),
    waitForApproval: vi.fn(async () => {}),
    register: vi.fn(
      async (_phrase: string, _options?: RegistrationOptions) => ({
        writePacked: async () => ({ success: true as const, objectId: 'o1' })
      })
    ),
    reconnect: vi.fn(),
    close: vi.fn(async () => {}),
    dispose: vi.fn()
  } satisfies SiaTransport
}

describe('shared target access', () => {
  beforeEach(() => vi.clearAllMocks())
  it('does not authorize creation when the registered app supports only existing identities', async () => {
    const accessTransport = transport()
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: false })
    )
    await expect(access.begin(AccountMode.Create)).rejects.toThrow(
      /does not support/
    )
    expect(accessTransport.connect).not.toHaveBeenCalled()
    expect(accessTransport.dispose).toHaveBeenCalledOnce()
  })

  it('retires a worker if the registered writer identity changes before approval', async () => {
    let current = app
    const registry = createTargetRegistry({ changed: verifiedId })
    registry.register({
      key: 'changed',
      app,
      access: { existing: true, create: true },
      create: () => ({ ...writer, getAppMeta: () => current })
    })
    current = { ...app, name: 'Different app' }
    const accessTransport = transport()
    const access = createTargetAccess(accessTransport, registry.get('changed')!)
    await expect(access.begin(AccountMode.Existing)).rejects.toThrow(
      /identity changed/
    )
    expect(accessTransport.dispose).toHaveBeenCalledOnce()
    expect(accessTransport.connect).not.toHaveBeenCalled()
  })

  it('passes the registered app identity and existing intent through the worker-backed access transport', async () => {
    const accessTransport = transport()
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    expect(await access.begin(AccountMode.Existing)).toBe(
      'https://provider.example/approve'
    )
    expect(accessTransport.connect).toHaveBeenCalledOnce()
    expect(Array.from(accessTransport.connect.mock.calls[0]![0].id)).toEqual(
      Array.from(app.id)
    )
    expect(accessTransport.connect.mock.calls[0]![0].name).toBe(
      'A registered app'
    )
    expect(accessTransport.connect.mock.calls[0]![1]).toEqual({
      existingOnly: true
    })
    await access.waitForApproval()
    const result = await access.finish('existing recovery words')
    expect(accessTransport.register).toHaveBeenCalledOnce()
    expect(accessTransport.register).toHaveBeenCalledWith(
      'existing recovery words',
      { existingOnly: true }
    )
    expect(writer.initialize).toHaveBeenCalledWith(result.session)
  })

  it('lets a person correct a proven pre-dispatch phrase rejection without new approval', async () => {
    const accessTransport = transport()
    accessTransport.register.mockRejectedValueOnce(
      Object.assign(new Error('Invalid recovery phrase'), {
        name: 'SiaAdmissionRejected'
      })
    )
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    await access.begin(AccountMode.Existing)
    await access.waitForApproval()
    await expect(access.finish('wrong words')).rejects.toThrow(
      'Invalid recovery phrase'
    )
    const connected = await access.finish('correct recovery words')
    expect(connected.writer).toBe(writer)
    expect(accessTransport.connect).toHaveBeenCalledOnce()
    expect(accessTransport.register).toHaveBeenCalledTimes(2)
  })

  it('does not retry registration after an outcome without pre-dispatch evidence', async () => {
    const accessTransport = transport()
    accessTransport.register.mockRejectedValueOnce(
      new Error('Registration outcome unknown')
    )
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    await access.begin(AccountMode.Existing)
    await access.waitForApproval()
    await expect(access.finish('words')).rejects.toThrow(
      'Registration outcome unknown'
    )
    await expect(access.finish('words')).rejects.toThrow(/approval must finish/)
    expect(accessTransport.register).toHaveBeenCalledOnce()
    expect(writer.initialize).not.toHaveBeenCalled()
  })

  it('does not register again when target initialization fails after a successful registration', async () => {
    const accessTransport = transport()
    const brokenWriter = {
      ...writer,
      initialize: vi.fn(async () => {
        throw new Error('Target initialization failed')
      })
    }
    const registry = createTargetRegistry({ broken: verifiedId })
    registry.register({
      key: 'broken',
      app,
      access: { existing: true, create: false },
      create: () => brokenWriter
    })
    const access = createTargetAccess(accessTransport, registry.get('broken')!)
    await access.begin(AccountMode.Existing)
    await access.waitForApproval()
    await expect(access.finish('words')).rejects.toThrow(
      'Target initialization failed'
    )
    await expect(access.finish('words')).rejects.toThrow(/approval must finish/)
    expect(accessTransport.register).toHaveBeenCalledOnce()
  })

  it('does not initialize the target after approval denial', async () => {
    const accessTransport = transport()
    accessTransport.waitForApproval.mockRejectedValueOnce(
      new Error('Approval denied')
    )
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    await access.begin(AccountMode.Existing)
    await expect(access.waitForApproval()).rejects.toThrow('Approval denied')
    await expect(access.finish('words')).rejects.toThrow(/approval must finish/)
    expect(accessTransport.register).not.toHaveBeenCalled()
    expect(writer.initialize).not.toHaveBeenCalled()
    await access.cancel()
    expect(accessTransport.dispose).toHaveBeenCalledOnce()
  })

  it('rejects unsafe approval addresses and retires the access owner', async () => {
    const accessTransport = transport()
    accessTransport.connect.mockResolvedValueOnce('javascript:alert(1)')
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    await expect(access.begin(AccountMode.Existing)).rejects.toThrow(
      /approval address/
    )
    expect(accessTransport.dispose).toHaveBeenCalledOnce()
    expect(accessTransport.register).not.toHaveBeenCalled()
  })

  it('cancels waiting approval and does not register after a late reply', async () => {
    let finishApproval!: () => void
    const accessTransport = transport()
    accessTransport.waitForApproval.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishApproval = resolve
        })
    )
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    await access.begin(AccountMode.Create)
    const waiting = access.waitForApproval()
    await access.cancel()
    finishApproval()
    await waiting.catch(() => {})
    await expect(access.finish('some recovery words')).rejects.toThrow(
      /cancelled/
    )
    expect(accessTransport.dispose).toHaveBeenCalledOnce()
    expect(accessTransport.register).not.toHaveBeenCalled()
  })

  it('returns from cancelling without waiting for a provider that has not answered', async () => {
    // An orderly close joins the SDK call that carries the question, and that
    // call ends when the indexer decides, not when the person does. This is that
    // close: it never settles.
    const accessTransport = transport()
    accessTransport.close.mockImplementation(() => new Promise<void>(() => {}))
    accessTransport.waitForApproval.mockImplementationOnce(
      () => new Promise<void>(() => {})
    )
    const access = createTargetAccess(
      accessTransport,
      target({ existing: true, create: true })
    )
    await access.begin(AccountMode.Create)
    void access.waitForApproval().catch(() => {})
    await expect(
      Promise.race([
        access.cancel().then(() => 'returned'),
        new Promise((resolve) => setTimeout(() => resolve('stuck'), 50))
      ])
    ).resolves.toBe('returned')
    expect(accessTransport.dispose).toHaveBeenCalledOnce()
    expect(accessTransport.close).not.toHaveBeenCalled()
  })
})
