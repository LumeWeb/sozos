import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  SignInKind,
  type CloudProvider,
  type CloudProviderPlugin,
  type SignInRequest
} from '@sozos/cloud'
import { messageOf, type AuthSession } from '@sozos/contracts'
import { useMigration } from '@/context'
import { cloudRegistry } from '@/plugins'
import { buildHost } from '@/lib/build-host'
import {
  logConnectionFailed,
  logConnectionRefused,
  logConnectionStarted,
  logConnectionSucceeded
} from '@/lib/connection-log'
import {
  buildProvider,
  refusalFor,
  type ProviderBuild,
  type ProviderProblem
} from '@/lib/build-provider'
import { popupDrives } from '@/lib/drive-names'
import {
  clearDriveSession,
  clearDriveSessions,
  loadDriveSession,
  peekDriveSession,
  saveDriveSession
} from '@/lib/drive-sessions'

/** What the drive card can say about one drive. */
export enum SourceState {
  Disconnected = 'disconnected',
  Connecting = 'connecting',
  Connected = 'connected',
  NeedsReconnect = 'needs-reconnect'
}

/** The one state the card reads, decided by what the session and the drive say. */
function connectionState(
  connectedName: string | null,
  expiredProvider: string | null,
  connecting: string | null
): SourceState {
  if (connectedName) return SourceState.Connected
  // An attempt in flight is the state the person is in, even when the last thing
  // that happened was an expiry: the connecting card is the only one that carries
  // the way out of a window that never answers.
  if (connecting) return SourceState.Connecting
  return expiredProvider ? SourceState.NeedsReconnect : SourceState.Disconnected
}

/** A drive waiting for an answer, and what its own last press said. */
export interface SignInAsk {
  /** The drive that is asking, by registry key. */
  provider: string
  request: SignInRequest
  /** What the drive said went wrong, in its own words. */
  error: string | null
}

/** A drive built before its press, and whether its preparation has finished. */
interface Warm {
  provider: CloudProvider
  settled: boolean
}

/** A sign-in in progress: its drive, and whether it is waiting for a click. */
interface SignInProgress {
  provider: string
  paused: boolean
}

/** What the card tells the person about the attempt that just finished. */
export interface SourceNotice {
  tone: 'ok' | 'error'
  message: string
}

/**
 * Builds a drive from its key, or reports why this build cannot.
 *
 * Every path that needs a provider comes through here, so the ways a build
 * can be wrong (a missing client id, a provider that refuses its configuration)
 * become a sentence in one place.
 */
function buildDrive(
  plugin: CloudProviderPlugin,
  credentials?: Record<string, unknown>
): ProviderBuild {
  return buildProvider(plugin, {
    host: buildHost(window.location.origin),
    ...(credentials ? { credentials } : {})
  })
}

/**
 * Everything the drive card does over time: which drive is being signed into,
 * which one is waiting for a click to continue, which stored sign-in has lapsed,
 * and the three ways a sign-in can ask for input.
 *
 * It is a hook because the four visual states are arrangements of one session,
 * and a state decided here cannot be decided twice.
 */
export function useSourceConnection() {
  const {
    sourceProvider,
    openSource,
    closeSource,
    setSelectedFiles,
    setTransferPlan,
    isExecuting,
    isResuming,
    migrationPlan,
    beginResume,
    leaveResume,
    setMigrationError
  } = useMigration()
  const navigate = useNavigate()

  // One sign-in attempt: its drive, and whether it is paused waiting for the
  // click that opens its window. The two are one value, so a paused attempt
  // cannot lose the drive it was paused for.
  const [progress, setProgress] = useState<SignInProgress | null>(null)
  // In flight and paused are two answers, not one: a paused attempt outlives the
  // call that paused it, and only a paused attempt offers a click to continue.
  const connecting = progress && !progress.paused ? progress.provider : null
  const readyFor = progress?.paused ? progress.provider : null
  // A stored sign-in that expired while nobody was looking. The card says so and
  // offers Connect, because renewing it means a sign-in window only a click can
  // justify.
  const [expiredProvider, setExpiredProvider] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [signIn, setSignIn] = useState<SignInAsk | null>(null)
  const [notice, setNotice] = useState<SourceNotice | null>(null)
  // A drive this build cannot start. Held apart from `notice` because it is not
  // the outcome of an attempt: nothing was attempted, and nothing failed.
  const [problem, setProblem] = useState<ProviderProblem | null>(null)

  const connectionAttempt = useRef(0)
  const popupAbort = useRef<AbortController | null>(null)
  const prepared = useRef<{ name: string; provider: CloudProvider } | null>(
    null
  )
  // One prepared provider per drive, kept for the press that signs in: a second
  // instance would start its script and its client over, and the click would
  // spend itself on that wait. `settled` says whether that wait is over, so a
  // press that beats it still gets the window it can open.
  const warm = useRef(new Map<string, Warm>())
  // A consent is read once per page load: a permission explained twice is a
  // permission nobody reads the second time.
  const consented = useRef(new Set<string>())
  const restored = useRef(false)

  useEffect(
    () => () => {
      connectionAttempt.current++
      popupAbort.current?.abort()
      popupAbort.current = null
      prepared.current = null
      warm.current.clear()
    },
    []
  )

  // A window opened after an await is a window a browser may refuse: the click
  // that opened it is spent by the time the drive's script has loaded. A drive is
  // therefore prepared as soon as somebody reaches for it, which is before the
  // press that would spend itself waiting; nothing is loaded for a drive nobody
  // reached for.
  function prepare(name: string) {
    const plugin = cloudRegistry.getPlugin(name)
    prepareDrive(plugin?.name ?? name)
  }

  // A reload should not cost a consent screen. Any drive this tab signed into
  // still has a live bearer credential in sessionStorage, so the provider is
  // rebuilt around it and the card continues where it was. Nothing is opened and
  // nothing is fetched: a token that cannot be used is dropped.
  useEffect(() => {
    if (restored.current || sourceProvider) return
    restored.current = true
    const candidates = isResuming
      ? [migrationPlan?.source.adapter]
      : popupDrives()
    let cancelled = false
    void (async () => {
      /* oxlint-disable no-await-in-loop -- the drives are tried in order and the first that restores wins; a later one must not adopt an earlier one's answer */
      for (const name of candidates) {
        if (!name) continue
        const plugin = cloudRegistry.getPlugin(name)
        if (!plugin) continue
        // Peek before building: a provider that nobody signed into should not be
        // constructed, and expiry can only be judged once the provider is known.
        const stored = peekDriveSession(name)
        if (!stored) continue
        const built = buildDrive(plugin)
        if (!built.ok) continue
        const provider = built.provider
        // A provider with its own cached account can renew a lapsed token, so a
        // session that has merely expired is still worth handing back to it.
        const session = loadDriveSession(name, {
          allowExpired: provider.renewsFromCache === true
        })
        if (!session) continue
        try {
          provider.restoreSession?.(session)
        } catch {
          // A provider that refuses the stored shape is a provider that will ask.
          clearDriveSession(name)
          continue
        }
        let live = session
        if (session.expiresAt - Date.now() <= 0 && provider.refreshAuth) {
          try {
            // Renewal on load is silent by definition: nobody has clicked
            // anything, so a provider that would ask must not be asked. Google
            // Identity Services opens a window from inside a token request.
            provider.allowInteractiveAuth?.(false)
            try {
              live = await provider.refreshAuth()
            } finally {
              provider.allowInteractiveAuth?.(true)
            }
          } catch {
            // Cached account gone too: the state is "sign in again".
            clearDriveSession(name)
            setExpiredProvider(name)
            continue
          }
          saveDriveSession(name, live)
        }
        if (cancelled) return
        openSource({ provider, auth: live })
        return
      }
      /* oxlint-enable no-await-in-loop */
    })()
    return () => {
      cancelled = true
    }
  }, [
    isResuming,
    migrationPlan?.source.adapter,
    openSource,
    closeSource,
    sourceProvider
  ])

  const busy =
    (progress !== null && !progress.paused) || restoring || isExecuting

  /** Abandon any pending sign-in. A late provider result is ignored by attempt id. */
  function cancelSignIn() {
    connectionAttempt.current++
    popupAbort.current?.abort()
    popupAbort.current = null
    prepared.current = null
    setProgress(null)
  }

  function openForm(plugin: CloudProviderPlugin, request: SignInRequest) {
    // Choosing another drive is an answer to the last refusal, including when
    // that drive asks through a form: the note explains a sign-in the person is
    // no longer attempting.
    setProblem(null)
    setSignIn({ provider: plugin.name, request, error: null })
  }

  function closeForm() {
    connectionAttempt.current++
    popupAbort.current?.abort()
    popupAbort.current = null
    setProgress(null)
    setSignIn(null)
  }

  /**
   * Leave this drive to sign into another one, keeping what this tab signed into.
   *
   * The selection goes, because it belongs to the drive being left; the stored
   * sessions stay, because comparing two drives is not a request to sign out of
   * either. Undoing a selection costs a walk, and a sign-in costs a password.
   */
  function switchDrive() {
    if (busy || isResuming) return
    closeSource()
    setSelectedFiles([])
    setTransferPlan(null)
    setNotice(null)
    setExpiredProvider(null)
  }

  /**
   * Drop the chosen drive but keep the Sia connection and any saved import.
   *
   * Every stored drive session goes, including ones this tab is no longer using:
   * a token for an unused provider is access nobody asked to keep.
   */
  function disconnect() {
    if (busy || isResuming) return
    // MSAL keeps its account cache in its own keys; clearing only this app's store would
    // sign the same person straight back in on the next Connect.
    sourceProvider?.disconnect?.()
    // The prepared instance holds the account cache that was just cleared, so the
    // press after this one is answered by a new one.
    warm.current.delete(sourceProvider?.name ?? '')
    prepareDrive(sourceProvider?.name ?? '')
    clearDriveSessions()
    closeSource()
    setSelectedFiles([])
    setTransferPlan(null)
    setNotice(null)
    setExpiredProvider(null)
  }

  /**
   * Builds a drive once and prepares it, so the press that follows waits for
   * nothing: a window opened after an await is a window a browser may refuse.
   */
  function prepareDrive(name: string) {
    if (!name || warm.current.has(name)) return
    const plugin = cloudRegistry.getPlugin(name)
    if (!plugin) return
    const built = buildDrive(plugin)
    if (!built.ok) return
    // A drive that takes its values from a form is built around them, so it is
    // prepared by the press that has them, not before it.
    if (!built.provider.preparePopupAuth) return
    const entry: Warm = { provider: built.provider, settled: false }
    warm.current.set(name, entry)
    const preparation = built.provider.preparePopupAuth?.()
    if (!preparation) entry.settled = true
    else
      void preparation.then(
        () => (entry.settled = true),
        () => {}
      )
  }

  async function connect(name: string, credentials?: Record<string, unknown>) {
    if (busy) return
    const plugin = cloudRegistry.getPlugin(name)
    if (!plugin) {
      setNotice({ tone: 'error', message: `Provider ${name} not found` })
      return
    }
    // Before a window, a script or an explanation: a sign-in this build cannot
    // perform is refused where it was asked for. Asking someone to read why a
    // drive needs their files, for a consent that cannot open, is the worst
    // version of this bug.
    const refusal = refusalFor(plugin, buildHost(window.location.origin))
    if (refusal) {
      logConnectionRefused(name, `${refusal.headline} ${refusal.detail}`)
      setNotice(null)
      setProblem(refusal)
      return
    }
    setProblem(null)
    const request = plugin.signIn(buildHost(window.location.origin))
    // A drive that keeps its credentials asks for them, and asks again from the
    // same dialog if they were wrong.
    if (request.kind === SignInKind.Prompt && !credentials) {
      openForm(plugin, request)
      return
    }
    // A permission screen is read once per page load, and only after the build
    // has said it can open one at all.
    if (
      request.kind === SignInKind.Popup &&
      request.consent &&
      !consented.current.has(name)
    ) {
      openForm(plugin, request)
      return
    }
    logConnectionStarted(name)
    const attempt = ++connectionAttempt.current
    const controller = new AbortController()
    popupAbort.current = controller
    setProgress({ provider: name, paused: false })
    setNotice(null)
    try {
      if (isResuming && plugin.name !== migrationPlan?.source.adapter)
        throw new Error('Source does not match the saved import')
      const preparedFor = prepared.current
      const continued = preparedFor?.name === name ? preparedFor.provider : null
      const warmed = continued ? undefined : warm.current.get(name)
      const previous = continued ?? warmed?.provider ?? null
      // Prepared but not finished: the press that reached here spent itself on
      // the wait, so the window it opens would be one a browser may refuse.
      const warming = warmed && !warmed.settled
      prepared.current = null
      setProgress((open) => (open ? { ...open, paused: false } : open))
      // A drive being continued was already built for its preparation, and
      // building it again would load its script twice and hand the window a
      // second client.
      let provider = previous
      if (!provider) {
        const built = buildDrive(plugin, credentials)
        if (!built.ok) {
          if (attempt === connectionAttempt.current) setProblem(built.problem)
          return
        }
        provider = built.provider
      }
      // A drive prepared for this press opens its window inside the click; one
      // that is still preparing, or was just built, has to spend the click on
      // that wait, and asks for a fresh one rather than opening into a refusal.
      if (!previous || warming) {
        const preparation = provider.preparePopupAuth?.()
        if (preparation) {
          await preparation
          if (attempt !== connectionAttempt.current) return
          if (warmed) warmed.settled = true
          prepared.current = { name, provider }
          setProgress({ provider: name, paused: true })
          return
        }
      }
      const session: AuthSession = await provider.authenticate(
        controller.signal
      )
      if (attempt !== connectionAttempt.current) return
      if (!isResuming) {
        // A different account must not inherit the previous review or transfer.
        setSelectedFiles([])
        setTransferPlan(null)
      }
      openSource({ provider, auth: session })
      // Only a drive that signs in without being told anything can sign in
      // again from storage; a form's values are never kept.
      if (request.kind === SignInKind.Popup) saveDriveSession(name, session)
      setExpiredProvider(null)
      setSignIn(null)
      logConnectionSucceeded(name)
      setNotice({ tone: 'ok', message: `Connected to ${plugin.label}` })
    } catch (cause) {
      if (attempt === connectionAttempt.current) {
        const message = messageOf(cause, 'Could not connect the drive')
        logConnectionFailed(name, message)
        // A drive that asked through a form reports its failure in the form,
        // where the field that caused it is still on screen.
        if (request.kind === SignInKind.Prompt)
          setSignIn((open) => (open ? { ...open, error: message } : open))
        else setNotice({ tone: 'error', message })
      }
    } finally {
      if (attempt === connectionAttempt.current) {
        popupAbort.current = null
        // A paused attempt is the click the card is offering, so it outlives
        // the call that reached it.
        setProgress((open) => (open?.paused ? open : null))
      }
    }
  }

  /** The click that follows an explanation or a script load: no second window. */
  function continueSignIn(name: string) {
    void connect(name)
  }

  /** The click that follows a consent: the drive it was about, from the top. */
  function acceptConsent() {
    if (!signIn || signIn.request.kind !== SignInKind.Popup) return
    consented.current.add(signIn.provider)
    const provider = signIn.provider
    setSignIn(null)
    void connect(provider)
  }

  /** The values a drive's own form asked for, on their way to its `create`. */
  function answerSignIn(values: Record<string, string>) {
    if (!signIn) return
    setSignIn({ ...signIn, error: null })
    void connect(signIn.provider, values)
  }

  async function resume() {
    if (busy) return
    setRestoring(true)
    try {
      await beginResume()
    } catch (cause) {
      setMigrationError(messageOf(cause))
    } finally {
      setRestoring(false)
    }
  }

  async function leave() {
    if (busy) return
    setRestoring(true)
    try {
      await leaveResume()
      void navigate('/')
    } catch (cause) {
      setMigrationError(
        cause instanceof Error
          ? cause.message
          : 'Could not close the connection'
      )
    } finally {
      setRestoring(false)
    }
  }

  const connectedName = sourceProvider?.name ?? null
  const state = connectionState(connectedName, expiredProvider, connecting)

  return {
    state,
    connectedName,
    connecting,
    readyFor,
    expiredProvider,
    busy,
    notice,
    problem,
    signIn,
    connect,
    continueSignIn,
    prepare,
    cancelSignIn,
    switchDrive,
    disconnect,
    closeForm,
    answerSignIn,
    acceptConsent,
    resume,
    leave
  }
}

export type SourceConnection = ReturnType<typeof useSourceConnection>
