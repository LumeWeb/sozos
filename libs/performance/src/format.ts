/** Bytes as a person reads them, in the units a report states. */
export function formatBytes(bytes: number): string {
  if (!(bytes > 0)) return '0 B'
  // A rate slower than a byte per second still has to name a unit, and rounding
  // it up to a whole byte would overstate what moved.
  if (bytes < 1) return '<1 B'
  const units = ['B', 'kB', 'MB', 'GB', 'TB']
  // Thousands, so a rate here is comparable with the figure a connection is sold
  // in. The label and the divisor are one decision and are made together.
  const step = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1000))
  )
  const value = bytes / 1000 ** step
  return `${value >= 100 || step === 0 ? Math.round(value) : value.toFixed(1)} ${units[step]}`
}

/** A duration a report can print without a unit argument. */
export function formatSeconds(seconds: number): string {
  if (!(seconds > 0)) return '0s'
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  // Rounding the remainder on its own can carry it to 60, so the total is rounded
  // first and both parts are derived from it.
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}m ${total % 60}s`
}

/** A rate, in the same units as the bytes it moved. */
export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`
}
