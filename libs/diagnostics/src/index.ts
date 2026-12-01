/**
 * Diagnostics for one app: where a record goes, and what it is allowed to say.
 *
 * This package owns the configuration and the sinks. It owns no list of
 * categories: a package names itself where it lives, and the levels here are
 * written by whoever is debugging, by category, at the moment they need them.
 */
export {
  configureDiagnostics,
  currentDiagnostics,
  forgetDiagnostics,
  workerLogSpec,
  type Diagnostics,
  type DiagnosticsOptions
} from './configure'
export { loggersFor, DEFAULT_LEVEL } from './loggers'
export { parseSpec, ROOT, type Spec, type SpecEntry } from './spec'
export {
  resolveSpec,
  PARAM,
  STORAGE_KEY,
  type ResolvedSpec,
  type SpecSources
} from './enable'
export { browserStorage, rememberSpec, storedSpec } from './storage'
export {
  cleanText,
  createSecretList,
  MARK,
  redactRecord,
  redacting
} from './redact'
export { createMemorySink, DEFAULT_SIZE, type MemorySink } from './memory'
export {
  attachWorkerLogging,
  recordFromWire,
  wireRecordOf,
  type WorkerMessages
} from './receive'
export {
  forwardingSink,
  configureForwarder,
  installWorkerForwarder,
  toWire,
  RECORD_KEY,
  SPEC_KEY,
  type Post,
  type WireRecord
} from './forward'
export {
  diagnosticsText,
  downloadDiagnostics,
  environmentOf,
  type ReportContext
} from './export'
