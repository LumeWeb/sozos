// The expectation the review recorded travels with the read, so a reader that
// checks a revision knows which one was reviewed.
import type { FileResource } from '@sozos/contracts'
import { expect, it, vi } from 'vitest'
import { fixture } from './test-fixture'

it('hands the reader the reviewed revision, not a promise the reader has to infer', async () => {
  const f = await fixture()
  const file = {
    ...f.plan.items[0]!.selection.file,
    size: 10 as FileResource['size'],
    revision: 'rev-1'
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(file)
  const plan = await f.engine.prepareBytes(f.source, f.target, [file])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(10))
        controller.close()
      }
    })
  )

  await f.engine.executeBytes(plan, f.source, f.target)

  expect(f.source.readFile).toHaveBeenCalledWith('0', undefined, undefined, {
    revision: 'rev-1'
  })
})

it('says nothing about a revision the source never recorded', async () => {
  const f = await fixture()
  const file = {
    ...f.plan.items[0]!.selection.file,
    size: 10 as FileResource['size']
  }
  vi.mocked(f.source.getMetadata).mockResolvedValue(file)
  const plan = await f.engine.prepareBytes(f.source, f.target, [file])
  vi.mocked(f.source.readFile).mockResolvedValue(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(10))
        controller.close()
      }
    })
  )

  await f.engine.executeBytes(plan, f.source, f.target)

  // Absent rather than an empty object: a reader is told to check a value only when
  // one was recorded.
  expect(f.source.readFile).toHaveBeenCalledWith(
    '0',
    undefined,
    undefined,
    undefined
  )
})
