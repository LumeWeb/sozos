import { fileTypeFromBuffer } from 'file-type'
import { STAGE } from '@sozos/contracts'
import type {
  FileResource,
  Meter,
  PlannedFileMetadata,
  ProviderCapabilities,
  ReadFileExpectation,
  SpanHandle,
  SpanLabels,
  StageName
} from '@sozos/contracts'

const SAMPLE_BYTES = 8192
const MAX_CHUNK_BYTES = 1024 * 1024
const INSPECTION_TIMEOUT_MS = 15000
const genericType = 'application/octet-stream'

const fallbackTypes: Readonly<Record<string, string>> = {
  txt: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  html: 'text/html',
  css: 'text/css',
  json: 'application/json',
  xml: 'text/xml',
  svg: 'image/svg+xml',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation'
}
const containerTypes = new Set(['application/zip', 'application/x-cfb'])

export function parseCloudTimestamp(input: string | undefined): number | null {
  if (!input) return null
  const value = Date.parse(input)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export interface InspectableSource {
  capabilities: ProviderCapabilities
  readFile(
    id: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
    expected?: ReadFileExpectation
  ): Promise<ReadableStream<Uint8Array>>
  /** Exact length of a source whose bytes are produced on demand. */
  measureFile?(id: string, signal?: AbortSignal): Promise<number>
}

/** The inspection budget, joined to whatever signal the caller passed. */
function inspectionSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(INSPECTION_TIMEOUT_MS)
  return signal ? AbortSignal.any([timeout, signal]) : timeout
}

/** Rejects when the signal aborts, whatever the work is still doing. */
function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      const stop = () => reject(signal.reason ?? new Error('Aborted'))
      if (signal.aborted) stop()
      else signal.addEventListener('abort', stop, { once: true })
    })
  ])
}

async function sample(
  source: InspectableSource,
  id: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const combined = inspectionSignal(signal)
  const pending = source.readFile(
    id,
    source.capabilities.supportsRangeRequests
      ? { start: 0, end: SAMPLE_BYTES - 1 }
      : undefined,
    combined
  )
  // The signal bounds the call as well as the stream: a provider that ignores it
  // would otherwise keep review waiting for a read that never settles.
  pending.then(
    (stream) => {
      if (combined.aborted) void stream.cancel(combined.reason).catch(() => {})
    },
    () => {}
  )
  const stream = await bounded(pending, combined)
  // Native fetch bodies are byte streams. Request exactly the remaining sample
  // so a large provider chunk cannot force an otherwise valid review to fail.
  // Keep the chunk cap for sources that do not support BYOB readers.
  let byob: ReadableStreamBYOBReader | null = null
  let defaultReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  try {
    byob = stream.getReader({ mode: 'byob' })
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    defaultReader = stream.getReader()
  }
  const reader = byob ?? defaultReader!
  const bytes = new Uint8Array(SAMPLE_BYTES)
  let length = 0
  const abort = () => {
    void reader.cancel(combined.reason).catch(() => {})
  }
  combined.addEventListener('abort', abort, { once: true })
  // One read at a time, into the sample the caller asked for. A stream hands out
  // its bytes in order, so the loop sets the bound and no parallel batch exists.
  const readOnce = (): Promise<ReadableStreamReadResult<Uint8Array>> =>
    byob
      ? byob.read(new Uint8Array(SAMPLE_BYTES - length))
      : defaultReader!.read()
  try {
    while (length < SAMPLE_BYTES) {
      if (combined.aborted) throw combined.reason
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await readOnce()
      if (done) break
      if (value.byteLength > MAX_CHUNK_BYTES)
        throw new Error('Source sample chunk exceeds bounded inspection limit')
      const take = Math.min(value.byteLength, SAMPLE_BYTES - length)
      bytes.set(value.subarray(0, take), length)
      length += take
    }
    if (combined.aborted) throw combined.reason
    return bytes.subarray(0, length)
  } finally {
    combined.removeEventListener('abort', abort)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** Probes selected source bytes. A detector hint is not evidence that a file is valid. */
/** Which reading named the type: the header, the drive, the name, or nothing. */
function basisOf(
  detected: { mime: string } | null,
  reported: string | null,
  inferred: string | undefined,
  signature: { mime: string } | undefined
): PlannedFileMetadata['typeBasis'] {
  if (detected) return 'signature'
  if (reported) return 'reported'
  if (inferred) return 'extension'
  if (signature) return 'signature'
  return 'unknown'
}

export async function inspectSelectedFile(
  source: InspectableSource,
  file: FileResource,
  preparedAt: number,
  signal?: AbortSignal
): Promise<PlannedFileMetadata> {
  if (!Number.isSafeInteger(preparedAt) || preparedAt <= 0)
    throw new Error('Invalid import-time timestamp')
  // A converted source reports the length of the export it has not produced yet, and
  // that is zero until it is measured, so the length is checked below.
  if (!file.converted && (!Number.isSafeInteger(file.size) || file.size <= 0))
    throw new Error('Empty or invalid source file cannot be imported')
  const time =
    file.modifiedTime &&
    Number.isSafeInteger(file.modifiedTime) &&
    file.modifiedTime > 0
      ? file.modifiedTime
      : preparedAt
  const directory = file.path.slice(0, file.path.lastIndexOf('/'))
  const timeBasis =
    time === file.modifiedTime ? ('source' as const) : ('import-time' as const)
  // A conversion states the format it produces. Sampling it would generate the
  // whole document again to learn what the source already reported, so this uses
  // the source's own statement.
  if (file.converted) {
    if (!file.mimeType)
      throw new Error('Converted source did not report the format it produces')
    // The plan carries the length a destination will check, so a source that can
    // measure the conversion supplies it; the reported size is only a bound. The
    // measurement runs under the same budget as a sample.
    const combined = inspectionSignal(signal)
    // A converted file's reported length is a bound — Google caps an export at 10 MB
    // — and the destination checks the plan's length against the bytes it receives, so
    // a source that cannot measure the conversion has no length to plan with.
    if (!source.measureFile)
      throw new Error('Converted source cannot report its conversion length')
    const measured = await bounded(
      source.measureFile(file.id, combined),
      combined
    )
    if (!Number.isSafeInteger(measured) || measured <= 0)
      throw new Error('Measured conversion length is not a positive integer')
    return {
      name: file.name,
      type: file.mimeType,
      size: measured as FileResource['size'],
      directory,
      createdAt: time,
      updatedAt: time,
      typeBasis: 'reported',
      timeBasis
    }
  }
  const bytes = await sample(source, file.id, signal)
  let signature: { mime: string } | undefined
  try {
    signature = await fileTypeFromBuffer(bytes, { maxBufferSize: SAMPLE_BYTES })
  } catch (error) {
    // Some container parsers require bytes beyond the review sample. Their
    // subtype is not established by the header alone.
    if (
      !(error instanceof Error) ||
      !['EndOfStreamError', 'BufferSizeError'].includes(error.name)
    )
      throw error
  }
  const reported =
    file.mimeType && file.mimeType !== genericType ? file.mimeType : null
  const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  const inferred = extension ? fallbackTypes[extension] : undefined
  const container = signature && containerTypes.has(signature.mime)
  const detected = signature && !container ? signature : null
  const type = detected
    ? detected.mime
    : (reported ?? inferred ?? signature?.mime ?? genericType)
  const typeBasis = basisOf(detected, reported, inferred, signature)
  return {
    name: file.name,
    type,
    size: file.size,
    directory,
    createdAt: time,
    updatedAt: time,
    typeBasis,
    timeBasis
  }
}

/** A meter that keeps nothing, for a coordinator nobody asked to measure. */
export const noMeter: Meter = {
  begin: () => nothing,
  record() {}
}

const nothing: SpanHandle = {
  move() {},
  waitedOnProducer() {},
  waitedOnConsumer() {},
  sent() {},
  end() {}
}

export interface ReadMeasurement {
  /** The file's opaque trace, which is an id and never a name. */
  trace: string
  labels: SpanLabels
}

/** The host a provider binding points at, for a label a report can print. */
export function hostOf(deployment: string | undefined): string | undefined {
  if (!deployment) return undefined
  try {
    return new URL(deployment).host
  } catch {
    return undefined
  }
}

function began(
  meter: Meter,
  name: StageName,
  labels: SpanLabels,
  trace: string
): SpanHandle {
  return meter.begin(name, labels, { trace })
}

/**
 * A source read, measured at the one seam every adapter's bytes pass through.
 *
 * The request is timed before the body exists, which is how long the drive's
 * server took to answer. The body is then timed from inside the stream: the wait
 * before a chunk arrives is time the source kept us waiting, and the gap before
 * the consumer asks for the next one is time we kept the source waiting. Those
 * two are what tell a slow source apart from a slow consumer of it.
 */
export async function measureRead(
  meter: Meter,
  measurement: ReadMeasurement,
  open: () => Promise<ReadableStream<Uint8Array>>
): Promise<ReadableStream<Uint8Array>> {
  const { labels, trace } = measurement
  // The file's own span opens before the request is made, so the time a source
  // took to answer sits inside the file that waited for it.
  const file = meter.begin(STAGE.file, labels, { trace })
  const headers = began(meter, STAGE.providerHeaders, labels, trace)
  const firstByte = began(meter, STAGE.providerFirstByte, labels, trace)
  const drain = began(meter, STAGE.providerDrain, labels, trace)
  let stream: ReadableStream<Uint8Array>
  try {
    stream = await open()
  } catch (error) {
    // The children end before the span that holds them, so a failed attempt still
    // encloses the wait it spent.
    headers.end()
    firstByte.end()
    drain.end()
    file.end()
    throw error
  }
  headers.end()
  const reader = stream.getReader()
  let deliveredAt = 0
  let sawFirstByte = false
  const finish = () => {
    firstByte.end()
    drain.end()
    file.end()
  }
  // A queue of zero, because the wrapper must never read ahead: the consumer's
  // first pull is what starts the source, and an eager wrapper would pull a chunk
  // the caller never asked for.
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const askedAt = Date.now()
        if (deliveredAt) drain.waitedOnConsumer(askedAt - deliveredAt)
        let next: ReadableStreamReadResult<Uint8Array>
        try {
          next = await reader.read()
        } catch (error) {
          finish()
          throw error
        }
        if (next.done) {
          finish()
          controller.close()
          return
        }
        const arrivedAt = Date.now()
        drain.waitedOnProducer(arrivedAt - askedAt)
        drain.move(next.value.byteLength)
        file.move(next.value.byteLength)
        if (!sawFirstByte) {
          sawFirstByte = true
          firstByte.move(next.value.byteLength)
          firstByte.end()
        }
        deliveredAt = arrivedAt
        controller.enqueue(next.value)
      },
      async cancel(reason) {
        finish()
        await reader.cancel(reason)
      }
    },
    { highWaterMark: 0 }
  )
}
