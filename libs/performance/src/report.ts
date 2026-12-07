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

/** One document, stable keys, built from what the profile kept. */
export function buildReport(parts: ReportParts): PerformanceReport {
  const rollups = rollupSpans(parts.spans)
  const run: RunSummary = {
    ...parts.run,
    bytesPerSecond:
      parts.run.seconds > 0 ? parts.run.bytes / parts.run.seconds : 0
  }
  return {
    version: 1,
    run,
    environment: parts.environment,
    stages: rollups,
    provider: parts.provider,
    destination: parts.destination,
    device: parts.device,
    verdict: verdictFor(rollups, parts.spans, run.seconds)
  }
}
