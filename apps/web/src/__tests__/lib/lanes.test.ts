/**
 * How many bins the run puts on the wire at once.
 *
 * The rail count is the app's answer to a memory question, so these tests state
 * the answer against what a browser reports and then watch a real plan of bins go
 * out over a fake destination, which is the only way to see two commits overlap.
 */
import { configureSync, resetSync } from '@logtape/logtape'
import { createLogRecorder } from '@logtape/testing/recorder'
import { afterEach, expect, it } from 'vitest'
import { delay } from '@sozos/contracts'
import type { DeviceSignals } from '@lumeweb/sia-upload-pool'
import { createStorage } from 'unstorage'
import memoryDriver from 'unstorage/drivers/memory'
import { TransferCoordinator, type JobLease } from '@sozos/transfer'
import { BIN_BYTES, BIN_LIMITS } from '@/lib/bins'
import { deviceLanes, resetDeviceLanes, transferLanes } from '@/lib/lanes'
import type {
  FileReader,
  FileResource,
  FileWriter,
  GroupedWrite
} from '@sozos/contracts'

const GIB = 1024 ** 3
const binding = {
  adapter: 'source',
  deployment: 'https://example.invalid',
  principal: 'account',
  namespace: 'drive',
  root: 'root'
}

function device(memoryGB?: number, cores = 8): DeviceSignals {
  return {
    cores,
    ...(memoryGB === undefined ? {} : { memoryBytes: memoryGB * GIB }),
    saveData: false,
    visible: true
  }
}

/** One file per bin, so the plan holds as many bins as it holds files. */
function files(count: number): FileResource[] {
  return Array.from({ length: count }, (_, index): FileResource => ({
    id: String(index),
    name: `a${index}.bin`,
    path: `/synthetic/a${index}.bin`,
    size: BIN_BYTES as FileResource['size'],
    modifiedTime: 1,
    mimeType: 'application/octet-stream',
    parentId: 'root'
  }))
}

/** A probe answer, so the ladder is stated without asking the allocator. */
const holds = (fits: boolean) => () => fits

function lease(): JobLease {
  return {
    async withExclusive(_id, body) {
      return body({
        lost: new AbortController().signal,
        assertHeld() {}
      })
    }
  }
}

/** Runs the app's own wiring: its bins, and the rails this device pays for. */
async function run(signals: DeviceSignals, fits = holds(false)) {
  const engine = new TransferCoordinator(
    createStorage({ driver: memoryDriver() }),
    lease(),
    {
      concurrency: 1,
      grouping: BIN_LIMITS,
      rails: transferLanes(signals, fits).commits
    }
  )
  const selected = files(4)
  let open = 0
  let peak = 0
  let bins = 0
  const source = {
    describe: async () => binding,
    getMetadata: async (id: string) => selected.find((file) => file.id === id)!,
    readFile: async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(10))
          controller.close()
        }
      })
  } as unknown as FileReader
  const target = {
    describe: async () => binding,
    async writeFile(path: string) {
      return { success: true as const, path, objectId: `solo:${path}` }
    },
    async writeGroup(writes: readonly GroupedWrite[]) {
      bins += 1
      open += 1
      peak = Math.max(peak, open)
      try {
        await delay()
        return writes.map((write) => ({
          id: write.id,
          result: {
            success: true as const,
            path: write.path,
            objectId: `group:${write.path}`
          }
        }))
      } finally {
        open -= 1
      }
    }
  } as unknown as FileWriter
  const plan = await engine.prepareBytes(source, target, selected)
  const results = await engine.executeBytes(plan, source, target)
  return { results, peak, bins }
}

it('gives a device that reports eight gigabytes two rails and a desktop three', () => {
  // Two commits are 2 × 120 MiB of buffers plus the two halves uploading. A machine
  // that reports 8 GiB is the smallest that runs this app on a desktop, and it pays
  // for two; the ceiling pays for three and not for four.
  expect(transferLanes(device(8)).commits).toBe(2)
  expect(transferLanes(device(16)).commits).toBe(3)
  expect(transferLanes(device(32)).commits).toBe(3)
})

it('keeps a small device to a single rail', () => {
  // Nothing lowers the cost of one commit, so a device that cannot pay for two
  // runs one at a time and says so through the budget rather than through a claim.
  expect(transferLanes(device(4), holds(true)).commits).toBe(1)
  expect(transferLanes(device(2), holds(true)).commits).toBe(1)
})

it('asks the allocator where the browser reports no memory', () => {
  // Safari and Firefox report nothing, and silence is not a measurement. The
  // allocator is asked for the two commits a second rail needs.
  const measured = transferLanes(device(undefined), holds(true))
  expect(measured.commits).toBe(2)
  // The raised floor is what the probe just held, so the two accounts agree.
  expect(measured.overBudget).toBe(false)
  expect(transferLanes(device(undefined), holds(false)).commits).toBe(1)
  // A device that did report memory needs no second opinion: the budget answers,
  // and a probe that would disagree is not consulted.
  expect(transferLanes(device(4), holds(true)).commits).toBe(1)
})

it('leaves a core for the page and stops at four preview lanes', () => {
  // Previews decode and scale on the page's own threads, so the count is cores
  // rather than bytes: one core stays with the page, and four lanes is the cap.
  expect(transferLanes(device(8, 1)).cpuLanes).toBe(1)
  expect(transferLanes(device(8, 2)).cpuLanes).toBe(1)
  expect(transferLanes(device(8, 6)).cpuLanes).toBe(4)
  expect(transferLanes(device(8, 32)).cpuLanes).toBe(4)
  // The write budget is not the preview answer: the same device states both.
  expect(transferLanes(device(8, 6))).toMatchObject({
    commits: 2,
    slabDepth: 1,
    cpuLanes: 4
  })
})

it('goes to one preview lane when the person asked to save data or the tab is hidden', () => {
  const many = device(32, 16)
  expect(transferLanes({ ...many, saveData: true }).cpuLanes).toBe(1)
  expect(transferLanes({ ...many, visible: false }).cpuLanes).toBe(1)
  expect(transferLanes(many).cpuLanes).toBe(4)
})

it('sends two bins at once on the rails the device allows', async () => {
  const { results, peak, bins } = await run(device(8))
  expect(bins).toBe(4)
  expect(results.every((result) => result.success)).toBe(true)
  // The rail count is a ceiling on commits in the air, not a target: four bins
  // over two rails run two at a time until the work is done.
  expect(peak).toBe(2)
})

it('sends three bins at once where the ceiling pays for three', async () => {
  const { results, peak, bins } = await run(device(32))
  expect(bins).toBe(4)
  expect(results.every((result) => result.success)).toBe(true)
  expect(peak).toBe(3)
})

it('sends two bins at once in a browser that reports no memory, once asked', async () => {
  const { results, peak } = await run(device(undefined), holds(true))
  expect(results.every((result) => result.success)).toBe(true)
  expect(peak).toBe(2)
})

it('sends one bin at a time where the budget buys one', async () => {
  const { results, peak, bins } = await run(device(4))
  expect(bins).toBe(4)
  expect(results.every((result) => result.success)).toBe(true)
  expect(peak).toBe(1)
})

afterEach(() => {
  resetSync()
  resetDeviceLanes()
})

it('records the budget the device settled on, and what it was read from', () => {
  const logs = createLogRecorder()
  configureSync({
    sinks: { logs: logs.sink },
    loggers: [
      { category: ['logtape', 'meta'], sinks: [] },
      { category: ['sozos'], lowestLevel: 'debug', sinks: ['logs'] }
    ]
  })
  // No memory reported: the budget comes from the allocator probe, which is the
  // case a report has to be able to see.
  const budget = deviceLanes()

  expect(logs.records).toHaveLength(1)
  logs.assertLogged({
    category: 'sozos.app.run',
    level: 'info',
    properties: {
      commits: budget.commits,
      slabDepth: budget.slabDepth,
      memory: 'unreported'
    }
  })
  // Asked once per page load: a second read is the same answer, not a second line.
  deviceLanes()
  expect(logs.records).toHaveLength(1)
})
