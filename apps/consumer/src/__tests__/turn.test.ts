import { expect, it } from 'vitest'
import { openRun } from '../mock'
import { prepareJob } from '../job'

/**
 * Two reviews asked for at once are still prepared one at a time.
 *
 * A page has one `window.Worker`, and the transport builds its worker on the first
 * connection: a second review that connected while the first was substituted would
 * be handed the real worker and would register against nothing. So the second
 * review starts after the first is done, and the order says so.
 */
it('prepares two reviews one after the other, not at once', async () => {
  const run = await openRun()
  const events: string[] = []
  const approve = run.approve
  run.approve = async (url: string) => {
    events.push('approve')
    return approve(url)
  }
  try {
    const first = prepareJob(run).then((job) => {
      events.push('first review prepared')
      return job
    })
    const second = prepareJob(run).then((job) => {
      events.push('second review prepared')
      return job
    })
    const [one, two] = await Promise.all([first, second])
    try {
      expect(one.plan.id).not.toBe(two.plan.id)
      expect(events).toEqual([
        'approve',
        'first review prepared',
        'approve',
        'second review prepared'
      ])
    } finally {
      await one.close()
      await two.close()
    }
  } finally {
    await run.close()
  }
})
