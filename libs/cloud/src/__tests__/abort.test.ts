import { describe, expect, it, vi } from 'vitest'
import { SIGN_IN_CANCELLED, untilAborted } from '../abort'

describe('a wait a person can end', () => {
  it('answers the work when nothing was cancelled', async () => {
    const controller = new AbortController()
    await expect(
      untilAborted(Promise.resolve('token'), controller.signal)
    ).resolves.toBe('token')
  })

  it('says the sign-in was cancelled when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const work = new Promise(() => {})
    await expect(untilAborted(work, controller.signal)).rejects.toThrow(
      SIGN_IN_CANCELLED
    )
  })

  it('stops waiting the moment the person cancels, and takes the late answer without a word', async () => {
    const controller = new AbortController()
    let answer: (value: string) => void = () => {}
    const work = new Promise<string>((resolve) => {
      answer = resolve
    })
    const pending = untilAborted(work, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(SIGN_IN_CANCELLED)
    // The window that was closed answers anyway. Nobody is waiting, and the
    // promise it lands on is not an unhandled rejection.
    answer('late-token')
    await Promise.resolve()
  })

  it('keeps the wording one word for every drive', () => {
    expect(SIGN_IN_CANCELLED).toBe('Sign-in cancelled')
  })

  it('forwards a failure that is not a cancellation', async () => {
    const controller = new AbortController()
    await expect(
      untilAborted(
        Promise.reject(new Error('popup blocked')),
        controller.signal
      )
    ).rejects.toThrow('popup blocked')
  })

  it('removes its listener once the work answers', async () => {
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    await untilAborted(Promise.resolve(1), controller.signal)
    expect(remove).toHaveBeenCalled()
  })
})
