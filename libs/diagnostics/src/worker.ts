/**
 * What a worker needs, and nothing else.
 *
 * A worker imports this instead of the package root so its bundle never reaches
 * the console sink, the record window or the export formatter: a worker has no
 * console to print to and no file to write.
 */
export {
  configureForwarder,
  forwardingSink,
  installWorkerForwarder,
  toWire,
  RECORD_KEY,
  SPEC_KEY,
  type Post,
  type WireRecord
} from './forward'
