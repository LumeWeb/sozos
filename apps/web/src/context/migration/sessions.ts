import { useCallback, useState } from 'react'
import type { CloudProvider } from '@sozos/cloud'
import type { AuthSession, SiaPackedWriter } from '@sozos/contracts'
import type { SiaStorageWriter } from '@sozos/sia-storage'
import type { TransferCoordinator } from '@sozos/transfer'

/**
 * The two sessions the app holds, each opened and closed whole.
 *
 * A drive is its provider and the account it reads as; a destination is the
 * writer, the app key that signs for it, and the one engine that uses both. Any
 * one of those without its companions is a state neither side can act on: the
 * first read fails far from the press that started it, or a slab is asked for a
 * signature nobody holds. Four independent pieces of state would make half a
 * session expressible, and a fifth call site could set one and forget the rest.
 *
 * Each session is one value, and the only ways to change it are to open it whole
 * or close it. The fields every reader already uses are projections of
 * these values, in one place, so a session crossing the context cannot arrive
 * in pieces.
 */

/** A drive, and the account the walk is reading as. */
export interface SourceSession {
  provider: CloudProvider
  auth: AuthSession
}

/** The Sia side: what writes, what signs, and what runs the writes. */
export interface DestinationSession {
  writer: SiaStorageWriter
  /** The app key's session. Held in memory for the length of the connection. */
  sdk: SiaPackedWriter
  /** The engine, built with the device's own slab budget. */
  engine: TransferCoordinator
}

export interface SourceSessionState {
  source: SourceSession | null
  openSource(session: SourceSession): void
  closeSource(): void
}

export interface DestinationSessionState {
  destination: DestinationSession | null
  openDestination(session: DestinationSession): void
  closeDestination(): void
}

export function useSourceSession(): SourceSessionState {
  const [source, setSource] = useState<SourceSession | null>(null)
  const openSource = useCallback(
    (session: SourceSession) => setSource(session),
    []
  )
  const closeSource = useCallback(() => setSource(null), [])
  return { source, openSource, closeSource }
}

export function useDestinationSession(): DestinationSessionState {
  const [destination, setDestination] = useState<DestinationSession | null>(
    null
  )
  const openDestination = useCallback(
    (session: DestinationSession) => setDestination(session),
    []
  )
  const closeDestination = useCallback(() => setDestination(null), [])
  return { destination, openDestination, closeDestination }
}
