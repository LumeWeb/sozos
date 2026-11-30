/**
 * The indexer a build talks to when nothing else names one.
 *
 * The app offers more than one storage provider, so this is only the answer for a
 * build with no `VITE_SIA_INDEXER_URL` and no provider chosen — which is why it
 * lives here, where the app, the storage writer and the worker all read it, instead
 * of being spelled out four times.
 */
export const DEFAULT_INDEXER_URL = 'https://sia.pinner.xyz'

/**
 * The public authenticated observations that decide whether two connections are
 * the same account pair.
 *
 * The binding holds no credentials and no display labels. Rotating a credential
 * keeps the same binding, so a pair that matched before a rotation still describes
 * the same account after one.
 */
export interface EndpointBinding {
  adapter: string
  deployment: string
  principal: string
  namespace: string
  root: string
  applicationId?: string
  credentialPublicId?: string
}

const REQUIRED = [
  'adapter',
  'deployment',
  'principal',
  'namespace',
  'root'
] as const
const OPTIONAL = ['applicationId', 'credentialPublicId'] as const

/** The comparison uses these fields only, in both directions. */
const FIELDS = [...REQUIRED, ...OPTIONAL] as const

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value !== ''
}

export function validBinding(value: unknown): value is EndpointBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    REQUIRED.every((field) => nonEmpty(record[field])) &&
    OPTIONAL.every(
      (field) => record[field] === undefined || nonEmpty(record[field])
    ) &&
    Object.keys(record).every((field) =>
      (FIELDS as readonly string[]).includes(field)
    )
  )
}

export function sameBinding(a: EndpointBinding, b: EndpointBinding): boolean {
  return FIELDS.every((field) => a[field] === b[field])
}
