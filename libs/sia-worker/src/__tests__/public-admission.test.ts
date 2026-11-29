import * as Comlink from 'comlink'
import { MessageChannel } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { SIA_ADMISSION_REJECTED, admissionRejected } from '@sozos/contracts'
import { isAdmissionRejected } from '..'

it('exposes the wire-safe pre-dispatch signal without treating ordinary failures as safe to retry', () => {
  const rejectedBeforeDispatch = Object.assign(
    new Error('Invalid recovery phrase'),
    {
      name: 'SiaAdmissionRejected'
    }
  )
  expect(isAdmissionRejected(rejectedBeforeDispatch)).toBe(true)
  expect(isAdmissionRejected(new Error('Invalid recovery phrase'))).toBe(false)
  expect(isAdmissionRejected(new Error('Registration outcome unknown'))).toBe(
    false
  )
})

it('carries the pre-dispatch signal across a Comlink endpoint', async () => {
  // Comlink ships an error's name with its message, and this signal is the name.
  // Retry decisions read it on this side of the boundary, so it is checked here
  // rather than on a value the worker never sends.
  const { port1, port2 } = new MessageChannel()
  Comlink.expose(
    {
      refuse: async () => {
        throw admissionRejected('Invalid recovery phrase')
      }
    },
    port1
  )
  const remote = Comlink.wrap<{ refuse(): Promise<void> }>(port2)
  const error = await remote.refuse().then(
    () => undefined,
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe('Invalid recovery phrase')
  expect((error as Error).name).toBe(SIA_ADMISSION_REJECTED)
  expect(isAdmissionRejected(error)).toBe(true)
  port1.close()
  port2.close()
})
