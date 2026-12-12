import { OUTCOME } from '@sozos/contracts'
import { createTestLease } from './test-lease'
import { expect, it, vi } from 'vitest'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import type { FileReader } from '@sozos/contracts'
import type { FileWriter } from '@sozos/contracts'
import type { FileResource, EndpointBinding } from '@sozos/contracts'
import { jobRecords } from './test-records'
import { TransferCoordinator } from '..'
const sourceBinding: EndpointBinding = {
  adapter: 'source',
  deployment: 'https://source.invalid',
  principal: 'reader',
  namespace: 'drive',
  root: 'selected'
}
const destinationBinding: EndpointBinding = {
  adapter: 'sia-storage',
  deployment: 'https://destination.invalid',
  principal: 'account',
  namespace: 'app',
  root: 'objects',
  applicationId: 'app',
  credentialPublicId: 'credential'
}
const file: FileResource = {
  id: 'file',
  name: 'a',
  path: '/a',
  size: 0 as FileResource['size'],
  mimeType: 'text/plain',
  modifiedTime: 1,
  parentId: 'selected',
  checksums: [{ algorithm: 'md5', value: 'RAW', encoding: 'hex' }]
}
async function setup(input = structuredClone(file)) {
  const storage = createStorage({ driver: memoryDriver() })
  const engine = new TransferCoordinator(storage, createTestLease())
  const source = {
    name: 'source',
    describe: vi.fn(async () => sourceBinding),
    getMetadata: vi.fn(async () => file),
    readFile: vi.fn(
      async () =>
        new ReadableStream<Uint8Array>({
          start(c) {
            c.close()
          }
        })
    )
  } as unknown as FileReader
  const target = {
    describe: vi.fn(async () => destinationBinding),
    getAppMeta: () => ({ name: 'target' }),
    writeFile: vi.fn(async () => ({ success: true }))
  } as unknown as FileWriter
  const plan = await engine.prepareBytes(source, target, [input], 'selected')
  return { engine, source, target, plan, storage }
}
it('refuses an unverified preview/legacy plan before payload work', async () => {
  const { engine, source, target, plan } = await setup()
  Object.assign(plan, { source: undefined })
  await expect(engine.executeBytes(plan, source, target)).rejects.toThrow(
    'transfer intent'
  )
  expect(source.readFile).not.toHaveBeenCalled()
  expect(target.writeFile).not.toHaveBeenCalled()
})
for (const side of ['source', 'destination'] as const)
  for (const field of [
    'principal',
    'namespace',
    'root',
    'deployment',
    ...(side === 'destination' ? ['applicationId', 'credentialPublicId'] : [])
  ]) {
    it(`rejects ${side} ${field} mismatch without a checkbox override or payload read`, async () => {
      const { engine, source, target, plan } = await setup()
      if (side === 'source')
        vi.mocked(source.describe!).mockResolvedValue({
          ...sourceBinding,
          [field]: 'wrong'
        })
      else
        vi.mocked(target.describe!).mockResolvedValue({
          ...destinationBinding,
          [field]: 'wrong'
        })
      await expect(engine.executeBytes(plan, source, target)).rejects.toThrow(
        'source or destination changed'
      )
      expect(source.readFile).not.toHaveBeenCalled()
      expect(target.writeFile).not.toHaveBeenCalled()
    })
  }
/** The one field each kind of saved evidence puts on a reviewed file. */
const EVIDENCE_FIELD = {
  checksum: {},
  revision: { revision: 'reviewed' },
  legacy: { hash: 'saved' }
} as const

for (const evidence of ['checksum', 'revision', 'legacy'] as const)
  it(`preserves saved ${evidence} source-change protection on initial execution`, async () => {
    const { engine, source, target, plan } = await setup({
      ...file,
      ...EVIDENCE_FIELD[evidence]
    })
    if (evidence === 'checksum') {
      // "no checksum" is absent, not explicitly undefined
      const withoutChecksums = { ...file }
      delete withoutChecksums.checksums
      vi.mocked(source.getMetadata).mockResolvedValue(withoutChecksums)
    }
    if (evidence === 'revision') {
      plan.items[0]!.selection.file.revision = 'reviewed'
      vi.mocked(source.getMetadata).mockResolvedValue({
        ...file,
        revision: 'changed'
      })
    }
    if (evidence === 'legacy') {
      plan.items[0]!.selection.file.hash = 'saved'
      const withoutHash = { ...file }
      delete withoutHash.hash
      vi.mocked(source.getMetadata).mockResolvedValue(withoutHash)
    }
    const result = await engine.executeBytes(plan, source, target)
    expect(result[0]).toMatchObject({
      success: false,
      error: expect.stringContaining('Source file changed')
    })
    expect(source.readFile).not.toHaveBeenCalled()
    expect(target.writeFile).not.toHaveBeenCalled()
  })
it('allows optional checksums and compares saved observations independent of order without normalizing raw values', async () => {
  const { engine, source, target, plan } = await setup({
    ...file,
    checksums: [
      { algorithm: 'unknown', value: 'RAW', encoding: 'opaque' },
      { algorithm: 'md5', value: 'raw', encoding: 'hex' }
    ]
  })
  vi.mocked(source.getMetadata).mockResolvedValue({
    ...file,
    checksums: [...plan.items[0]!.selection.file.checksums!].reverse()
  })
  expect((await engine.executeBytes(plan, source, target))[0]?.success).toBe(
    true
  )
  // Reviewed without a checksum, and reported without one: absent on both
  // sides, which is the case "no checksum" has to mean.
  const withoutChecksums = { ...file }
  delete withoutChecksums.checksums
  const next = await setup(withoutChecksums)
  vi.mocked(next.source.getMetadata).mockResolvedValue(withoutChecksums)
  expect(
    (await next.engine.executeBytes(next.plan, next.source, next.target))[0]
      ?.success
  ).toBe(true)
})
it('does not admit payload if an account query fails', async () => {
  const { engine, source, target, plan } = await setup()
  vi.mocked(target.describe!).mockRejectedValue(
    new Error('account unavailable')
  )
  await expect(engine.executeBytes(plan, source, target)).rejects.toThrow(
    'account unavailable'
  )
  expect(source.readFile).not.toHaveBeenCalled()
  expect(target.writeFile).not.toHaveBeenCalled()
})
it('checks identity again before pending work, not just at run admission', async () => {
  const { engine, source, target, plan } = await setup()
  vi.mocked(source.describe!)
    .mockResolvedValueOnce(sourceBinding)
    .mockResolvedValue({ ...sourceBinding, namespace: 'changed' })
  expect((await engine.executeBytes(plan, source, target))[0]).toMatchObject({
    success: false,
    error: expect.stringContaining('source or destination changed'),
    item: { outcome: { kind: OUTCOME.knownNotCommitted } }
  })
  expect(source.readFile).not.toHaveBeenCalled()
})
it('prepares detached new intent with verified endpoints without mutating a previous plan', async () => {
  const { engine, source, target, plan } = await setup()
  const files = [structuredClone(file)]
  const reviewed = await engine.prepareBytes(source, target, files, 'selected')
  expect(reviewed.id).not.toBe(plan.id)
  expect(reviewed.source).toEqual(plan.source)
  expect(reviewed.destination).toEqual(plan.destination)
  files[0]!.checksums = []
  expect(reviewed.items[0]!.selection.file.checksums).toEqual(file.checksums)
})
it('detaches the source observation before destination preparation can mutate its DTO', async () => {
  const f = await setup()
  const observation = structuredClone(sourceBinding)
  vi.mocked(f.source.describe!).mockResolvedValue(observation)
  vi.mocked(f.target.describe!).mockImplementation(async () => {
    observation.principal = 'changed-during-destination-query'
    return structuredClone(destinationBinding)
  })
  const reviewed = await f.engine.prepareBytes(
    f.source,
    f.target,
    [structuredClone(file)],
    'selected'
  )
  expect(reviewed.source.principal).toBe('reader')
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
})
it('does not let a destination observation rewrite a foreign source into reviewed authority', async () => {
  const f = await setup()
  const saved = await jobRecords(f.storage, f.plan.id)
  const foreign = { ...sourceBinding, principal: 'foreign-reader' }
  vi.mocked(f.source.describe!).mockResolvedValue(foreign)
  vi.mocked(f.target.describe!).mockImplementation(async () => {
    foreign.principal = 'reader'
    return structuredClone(destinationBinding)
  })
  await expect(
    f.engine.executeBytes(f.plan, f.source, f.target)
  ).rejects.toThrow('The source or destination changed')
  expect(f.source.readFile).not.toHaveBeenCalled()
  expect(f.target.writeFile).not.toHaveBeenCalled()
  expect(await jobRecords(f.storage, f.plan.id)).toEqual(saved)
})
it('does not admit duplicate reviewed destination paths even through a raw bound plan', async () => {
  const { engine, source, target, plan } = await setup()
  plan.items.push({ ...structuredClone(plan.items[0]!), id: 'duplicate' })
  await expect(engine.executeBytes(plan, source, target)).rejects.toThrow(
    'transfer intent'
  )
  expect(source.readFile).not.toHaveBeenCalled()
})
