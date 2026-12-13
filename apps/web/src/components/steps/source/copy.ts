import { driveLabel } from '@/lib/drive-names'

/**
 * What the drive card says about itself, in one place.
 *
 * The four states share a frame and a headline, and only the words differ. They are
 * held here so a change of wording is one edit, and so a test can name the sentence
 * without mounting the card.
 */
export interface SourceCopyInput {
  /** The connected drive's adapter key, when there is one. */
  connectedName: string | null
  isResuming: boolean
  /** The saved import's adapter, while resuming. */
  resumeAdapter: string | null | undefined
  /**
   * Whether that drive connects by picking rather than signing in.
   *
   * A drive with no account cannot be asked for one, so a resume asks it for the
   * folder it read before.
   */
  resumePicks: boolean
}

export function sourceTitle({
  connectedName,
  isResuming,
  resumeAdapter,
  resumePicks
}: SourceCopyInput): string {
  if (isResuming) {
    if (resumePicks) return 'Choose the same folder again to review.'
    return resumeAdapter
      ? `Connect ${driveLabel(resumeAdapter)} to review.`
      : 'Connect your original drive to review.'
  }
  return connectedName
    ? `Connected to ${driveLabel(connectedName)}.`
    : 'Choose your cloud drive.'
}

export function sourceLead({
  connectedName,
  isResuming,
  resumePicks
}: SourceCopyInput): string {
  if (isResuming) {
    if (resumePicks)
      return 'Choose the same folder as before to see what still needs attention. Nothing will be copied yet.'
    return 'Connect the same account as before to see what still needs attention. Nothing will be copied yet.'
  }
  return connectedName
    ? 'Open this drive, or use a different one. Your Sia app stays connected.'
    : 'Connect the drive that holds your files. You’ll approve access before you browse.'
}

export function sourceBadge(connectedName: string | null): string {
  return connectedName ? driveLabel(connectedName) : 'Not connected'
}

/** The line under a drive's name, per state. */
export function driveHint(input: {
  connected: boolean
  isResuming: boolean
  needsReconnect: boolean
  hasConnectedDrive: boolean
  /** The drive connects by picking, so a resume asks for a folder. */
  picks?: boolean
}): string {
  if (input.needsReconnect)
    return 'Your sign-in expired. Connect again to continue.'
  if (input.isResuming) {
    if (input.connected) return 'Connected. Review what remains next.'
    return input.picks
      ? 'Choose the folder you used before.'
      : 'Connect the account you used before.'
  }
  if (input.connected) return 'Ready to browse files.'
  return input.hasConnectedDrive
    ? 'Use this drive instead.'
    : 'Connect to browse your files.'
}

/** The drive row's control, per state. */
export function driveAction(input: {
  connected: boolean
  readyToContinue: boolean
  connecting: boolean
  hasConnectedDrive: boolean
}): string {
  if (input.connecting) return 'Preparing sign-in…'
  if (input.connected) return 'Connected'
  if (input.readyToContinue) return 'Continue sign-in'
  return input.hasConnectedDrive ? 'Switch' : 'Connect'
}

/** The same control's accessible name: the label alone is ambiguous on a row. */
export function driveActionLabel(input: {
  label: string
  connected: boolean
  readyToContinue: boolean
  hasConnectedDrive: boolean
}): string {
  if (input.connected) return `Connected to ${input.label}`
  if (input.readyToContinue) return `Continue ${input.label} sign-in`
  return `${input.hasConnectedDrive ? 'Switch to' : 'Connect'} ${input.label}`
}
