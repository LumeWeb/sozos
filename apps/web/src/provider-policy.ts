/** How a provider's approval is shown: inside this page, or in its own tab. */
export enum ApprovalDisplay {
  ExternalOnly = 'external-only',
  EmbedWithFallback = 'embed-with-fallback'
}

/** What a provider needs from a person before it will store anything. */
export enum ProviderRequirement {
  FreeAccount = 'free-account',
  PaidAccount = 'paid-account'
}
export interface StorageProviderChoice {
  readonly name: string
  readonly url: string
  readonly requirement: ProviderRequirement
  readonly signupUrl: string
  readonly price?: string
}

// Sia Storage offers a free account. The owner's Pinner portal build manifest
// includes portal-plugin-sia; Pinner's GetSiaIndexerURL derives sia.pinner.xyz,
// and Sharething's account policy maps it to a paid account at account.pinner.xyz.
// These describe the build and the account policy; a live connection and a price
// are read elsewhere.
//
// The first entry is the provider a new connection starts on.
const providers: readonly StorageProviderChoice[] = [
  {
    name: 'Pinner',
    url: 'https://sia.pinner.xyz',
    requirement: ProviderRequirement.PaidAccount,
    signupUrl: 'https://account.pinner.xyz/'
  },
  {
    name: 'Sia Storage',
    url: 'https://sia.storage',
    requirement: ProviderRequirement.FreeAccount,
    signupUrl: 'https://sia.storage/app'
  }
]

export function getStorageProviders(): StorageProviderChoice[] {
  return providers.map((provider) => ({ ...provider }))
}

function origin(address: string): string | null {
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1)
    return url.origin
  } catch {
    return null
  }
}

/** Hosted Sia Storage approval disallows framing; unknown providers default to a tab. */
export function approvalDisplay(providerUrl: string): ApprovalDisplay {
  const selected = origin(providerUrl)
  return selected === 'https://sia.pinner.xyz'
    ? ApprovalDisplay.EmbedWithFallback
    : ApprovalDisplay.ExternalOnly
}

const scheme = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * The indexer origin a typed address names. A bare host is assumed to be https,
 * because every indexer this app writes to serves https and asking for the scheme
 * is a way to mistype it.
 */
export function parseIndexerAddress(input: string): string {
  const typed = input.trim()
  if (!typed) throw new Error('Enter an indexer address')
  const selected = origin(scheme.test(typed) ? typed : `https://${typed}`)
  if (!selected) throw new Error('Indexer address must be an https origin')
  return selected
}

/**
 * The endpoint this build will ask for approval.
 *
 * A listed provider is answered as it is listed. Any other address has to be an
 * https origin, which is what the custom indexer field produces: an indexer this
 * build does not name is still a destination somebody chose, and the approval is
 * shown the way an unknown provider's is — in its own tab.
 */
export function approvalEndpoint(providerUrl: string): string {
  const listed = providers.find((provider) => provider.url === providerUrl)
  return listed ? listed.url : parseIndexerAddress(providerUrl)
}

/**
 * The endpoint a connection opens on.
 *
 * A resumed import reconnects the account it was saved against, and its plan
 * records the deployment that account lives on: the choice on screen belongs to a
 * new import, and using it here would write to a different account than the one the
 * review counted.
 *
 * The recorded deployment is answered as it was written, path and all: it is the
 * endpoint the review counted, and this runs while the screen draws, so a record
 * this build cannot parse is reported where a connection is opened, not here.
 */
export function connectionEndpoint({
  resuming,
  savedDeployment,
  providerUrl
}: {
  resuming: boolean
  savedDeployment: string | undefined
  providerUrl: string
}): string {
  if (resuming && savedDeployment) return savedDeployment
  // An empty answer is a screen with no endpoint yet, not an address to refuse.
  return providerUrl ? approvalEndpoint(providerUrl) : ''
}

/** The host an address points at, whatever its scheme, for saying it on screen. */
function hostOf(address: string): string {
  try {
    const url = new URL(address)
    if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1)
    return url.host
  } catch {
    return ''
  }
}

/** What the screen calls an indexer the build does not list: the host it points at. */
export function indexerName(address: string): string {
  return hostOf(address)
}

/**
 * An endpoint a connection can open on, as it was given.
 *
 * A resumed import takes the deployment its plan recorded as written, so the record
 * is checked here instead of where it was read: the screen draws before any press,
 * and a refusal belongs on the press that can report it. The path is part of the
 * endpoint, so only the scheme and the shape are checked.
 */
export function assertConnectionEndpoint(endpoint: string): string {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new Error(
      'The storage provider this import was saved with is not a URL'
    )
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error(
      'The storage provider this import was saved with must be an https address'
    )
  return endpoint
}

export function safeApprovalUrl(address: string): string {
  try {
    const url = new URL(address)
    if (
      url.protocol === 'https:' &&
      url.hostname &&
      !url.username &&
      !url.password
    )
      return url.toString()
  } catch {
    /* invalid URL */
  }
  throw new Error('Invalid storage provider approval address')
}
