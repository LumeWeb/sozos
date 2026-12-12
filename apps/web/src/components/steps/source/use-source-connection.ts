import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  SignInKind,
  type CloudProvider,
  type CloudProviderPlugin,
  type SignInRequest
} from '@sozos/cloud'
import { messageOf, type AuthSession } from '@sozos/contracts'
import type { LocalTree } from '@sozos/local-files'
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
import { renewableDrives } from '@/lib/drive-names'
import {
  clearDriveSession,
  clearDriveSessions,
  loadDriveSession,
  peekDriveSession,
  saveDriveSession
} from '@/lib/drive-sessions'
import { takeCompletedSignIn } from '@/lib/complete-sign-in'
import { rememberReturningDrive } from '@/lib/returning-drive'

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
    },
    []
  )

  // A consent screen cannot explain itself. Reading the explanation is also the
  // wait for the drive's script: by the time its button is pressed,
  // preparePopupAuth resolves without a promise and the click itself opens the
  // window.
  useEffect(() => {
    if (signIn?.request.kind !== SignInKind.Popup) return
    const plugin = cloudRegistry.getPlugin(signIn.provider)
    if (!plugin) return
    const built = buildDrive(plugin)
    if (built.ok) void built.provider.preparePopupAuth?.()
  }, [signIn])

  // A reload should not cost a consent screen. Any drive this tab signed into
  // still has a live bearer credential in sessionStorage, so the provider is
  // rebuilt around it and the card continues where it was. Nothing is opened and
  // nothing is fetched: a token that cannot be used is dropped.
  useEffect(() => {
    if (restored.current || sourceProvider) return
    restored.current = true
    let cancelled = false
    void (async () => {
      // A sign-in that left this page finished before mount. Its drive is the one
      // the person asked for, and its answer outranks anything stored: a stored
      // token is what this replaces.
      const finished = takeCompletedSignIn()
      const handoff = finished
        ? cloudRegistry.getPlugin(finished.name)
        : undefined
      if (finished && handoff) {
        const built = buildDrive(handoff)
        if (built.ok) {
          // The provider is what the card reads through, so it is given the
          // session before it is opened: a drive without its token answers the
          // first read as nobody while the card says connected.
          built.provider.restoreSession?.(finished.session)
          saveDriveSession(finished.name, finished.session)
          openSource({ provider: built.provider, auth: finished.session })
          setNotice({ tone: 'ok', message: `Connected to ${handoff.label}` })
          return
        }
      }
      const candidates = isResuming
        ? [migrationPlan?.source.adapter]
        : renewableDrives()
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
  }, [isResuming, migrationPlan?.source.adapter, openSource, sourceProvider])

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

  /**
   * Starts the drive the pick was asked for, and hands it what was picked.
   *
   * The tree travels as the drive's configuration, so `create` builds a provider
   * that already holds the files: nothing is read from disk twice, and a reload has
   * nothing stored to restore.
   */
  function answerPick(tree: LocalTree) {
    const pending = signIn
    if (!pending) return
    setSignIn(null)
    void connect(pending.provider, { tree })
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
    clearDriveSessions()
    closeSource()
    setSelectedFiles([])
    setTransferPlan(null)
    setNotice(null)
    setExpiredProvider(null)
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
    // A drive that connects to something on this machine is answered by pointing at
    // it: there is nothing to sign into, so the answer is the pick itself.
    if (request.kind === SignInKind.Pick && !credentials) {
      openForm(plugin, request)
      return
    }
    // A permission screen is read once per page load, and only after the build
    // has said it can open one at all.
    if (
      request.kind !== SignInKind.Prompt &&
      request.kind !== SignInKind.Pick &&
      request.consent &&
      !consented.current.has(name)
    ) {
      openForm(plugin, request)
      return
    }
    logConnectionStarted(name)
    // A drive that redirects takes the page with it. What the returning load
    // needs — which drive, which screen — is written before anything can leave.
    if (request.kind === SignInKind.Redirect)
      rememberReturningDrive(name, window.location.hash || '#/')
    const attempt = ++connectionAttempt.current
    const controller = new AbortController()
    popupAbort.current = controller
    setProgress({ provider: name, paused: false })
    setNotice(null)
    try {
      if (isResuming && plugin.name !== migrationPlan?.source.adapter)
        throw new Error('Source does not match the saved import')
      const previous =
        prepared.current?.name === name ? prepared.current.provider : null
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
      if (!previous) {
        const preparation = provider.preparePopupAuth?.()
        if (preparation) {
          await preparation
          if (attempt !== connectionAttempt.current) return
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
      // again from storage; a form's values are never kept. A drive that connects
      // by picking has no session to keep either: what it holds belongs to this
      // tab, so a reload asks for the pick again rather than restoring half of it.
      if (request.kind !== SignInKind.Prompt && !plugin.ephemeral)
        saveDriveSession(name, session)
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
    if (!signIn || signIn.request.kind === SignInKind.Prompt) return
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
    cancelSignIn,
    switchDrive,
    disconnect,
    closeForm,
    answerSignIn,
    answerPick,
    acceptConsent,
    resume,
    leave
  }
}

export type SourceConnection = ReturnType<typeof useSourceConnection>
