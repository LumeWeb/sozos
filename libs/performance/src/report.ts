import { STAGE } from '@sozos/contracts'
import type {
  DestinationEnds,
  DeviceEnds,
  PerformanceReport,
  ProviderEnds,
  RunEnvironment,
  RunSummary,
  Span
} from '@sozos/contracts'
import { rollupSpans } from './rollup'
import { verdictFor } from './verdict'

export interface ReportParts {
  run: Omit<RunSummary, 'bytesPerSecond'>
  environment: RunEnvironment
  spans: readonly Span[]
  provider: ProviderEnds
  destination: DestinationEnds
  device: DeviceEnds
}

/**
 * What a run moved, counted from the files' own spans.
 *
 * A read that failed and was tried again opens a span per attempt under the same
 * trace, so a file is one trace and its bytes are the most any attempt read: the
 * attempt that finished. A span with no trace cannot be told from another file's,
 * so it counts on its own.
 */
export function runFiles(spans: readonly Span[]): {
  files: number
  bytes: number
} {
  const perTrace = new Map<string, number>()
  let untraced = 0
  let untracedBytes = 0
  for (const span of spans) {
    if (span.name !== STAGE.file) continue
    if (!span.trace) {
      untraced += 1
      untracedBytes += span.bytes
      continue
    }
    perTrace.set(
      span.trace,
      Math.max(perTrace.get(span.trace) ?? 0, span.bytes)
    )
  }
  let bytes = untracedBytes
  for (const moved of perTrace.values()) bytes += moved
  return { files: perTrace.size + untraced, bytes }
}

/** One document, stable keys, built from what the profile kept. */
export function buildReport(parts: ReportParts): PerformanceReport {
  const rollups = rollupSpans(parts.spans)
  const run: RunSummary = {
    ...parts.run,
    bytesPerSecond:
      parts.run.seconds > 0 ? parts.run.bytes / parts.run.seconds : 0
  }
  return {
    version: 3,
    run,
    environment: parts.environment,
    stages: rollups,
    provider: parts.provider,
    destination: parts.destination,
    device: parts.device,
    verdict: verdictFor(
      rollups,
      parts.spans,
      run.seconds,
      !parts.environment.visible
    )
  }
}
