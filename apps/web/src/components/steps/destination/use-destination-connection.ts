import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { messageOf } from '@sozos/contracts'
import { isAdmissionRejected } from '@sozos/sia-worker'
import { AccountMode } from '@/target-registry'
import { useMigration } from '@/context'
import { storageApplications } from '@/plugins'
import {
  connectionEndpoint,
  getStorageProviders,
  indexerName
} from '@/provider-policy'
import {
  attemptReducer,
  AttemptAction,
  DestinationStage,
  IDLE_ATTEMPT,
  WordCopy
} from './destination-state'

/**
 * The Sia app side of setting up: choosing which app to write into, choosing the
 * storage account it will use, and the approval that proves the person owns that
 * account. Each of those is a stage, so the drive card's work stays where it is
 * while an approval is checked.
 *
 * The stages are: choose, the recovery words that are the account's identity, the
 * approval itself, and the confirmation. Everything that waits on a provider is
 * held here, so a component never holds a half-finished request.
 */

export function useDestinationConnection() {
  const navigate = useNavigate()
  const {
    destinationWriter,
    generateRecoveryPhrase,
    beginTargetAccess,
    waitForTargetApproval,
    completeTargetAccess,
    cancelTargetAccess,
    leaveResume,
    isResuming,
    migrationPlan
  } = useMigration()
  const targets = storageApplications.list()
  const providers = getStorageProviders()

  const [targetKey, setTargetKey] = useState(targets[0]?.key ?? '')
  const [chosenUrl, setProviderUrl] = useState(providers[0]?.url ?? '')
  // A resumed import answers with the deployment its plan recorded, so the provider
  // rows describe a choice only a new import has.
  const providerUrl = connectionEndpoint({
    resuming: isResuming,
    savedDeployment: migrationPlan?.destination.deployment,
    providerUrl: chosenUrl
  })
  // The attempt: which stage it is in and what that stage carries. The two
  // fields below are the person's own input, which outlives any one attempt.
  const [attempt, dispatch] = useReducer(attemptReducer, IDLE_ATTEMPT)
  const [savedWords, setSavedWords] = useState(false)
  const [enteredWords, setEnteredWords] = useState('')
  const {
    stage,
    mode,
    generatedWords,
    copy: copyStatus,
    approvalUrl,
    tabOpened: approvalTabOpened,
    error
  } = attempt

  const mounted = useRef(false)
  const attemptEpoch = useRef(0)
  const approvalWait = useRef(false)
  // The stage and the way out of an approval belong to the newest render, and the
  // teardown runs after the last one, so they are kept current outside rendering.
  const latest = useRef({ stage, cancelTargetAccess })
  useEffect(() => {
    latest.current = { stage, cancelTargetAccess }
  })

  /**
   * Leaving the screen abandons whatever it had pending: an attempt waiting for an
   * approval has nobody left to answer to.
   *
   * Strict Mode replays effects on mount, so only a real route exit abandons it: the
   * remount is what tells the two apart.
   */
  const leaveAttempt = useCallback(() => {
    mounted.current = false
    queueMicrotask(() => {
      if (
        mounted.current ||
        [
          DestinationStage.Select,
          DestinationStage.Complete,
          DestinationStage.Closing
        ].includes(latest.current.stage)
      )
        return
      attemptEpoch.current++
      approvalWait.current = false
      // The approval is provider-side and has no local undo; the request that
      // would have used it is already abandoned by the epoch above.
      void latest.current.cancelTargetAccess().catch(() => {})
    })
  }, [])

  useEffect(() => {
    mounted.current = true
    return leaveAttempt
  }, [leaveAttempt])

  const selected = targets.find((target) => target.key === targetKey)
  const provider = providers.find((choice) => choice.url === providerUrl)
  // A custom indexer is not in the listed set, so its name comes from the host.
  const providerLabel = provider?.name ?? indexerName(providerUrl)
  const approvalOpen =
    stage === DestinationStage.Approval || stage === DestinationStage.Waiting

  async function selectMode(chosen: AccountMode) {
    if (
      !selected?.modes.includes(chosen) ||
      (isResuming && chosen !== AccountMode.Existing)
    )
      return
    const epoch = attemptEpoch.current
    // A new set of words is not the set an earlier tick acknowledged.
    if (chosen === AccountMode.Create) setSavedWords(false)
    dispatch({ kind: AttemptAction.Chose, mode: chosen })
    if (chosen === AccountMode.Create) {
      try {
        const words = await generateRecoveryPhrase(providerUrl)
        // "Back to choices" is reachable while the words are being made, so the
        // answer can belong to an attempt the person has already ended.
        if (epoch !== attemptEpoch.current) return
        dispatch({ kind: AttemptAction.Words, words })
      } catch (cause) {
        if (epoch !== attemptEpoch.current) return
        dispatch({
          kind: AttemptAction.Failed,
          stage: DestinationStage.Failed,
          message:
            cause instanceof Error
              ? cause.message
              : 'Could not generate recovery words'
        })
      }
    }
  }

  async function copyRecoveryWords() {
    if (!generatedWords) return
    try {
      await navigator.clipboard.writeText(generatedWords)
      dispatch({ kind: AttemptAction.Copied, outcome: WordCopy.Copied })
    } catch {
      dispatch({ kind: AttemptAction.Copied, outcome: WordCopy.Failed })
    }
  }

  async function requestApproval() {
    if (
      !selected ||
      !providerUrl ||
      !mode ||
      (mode === AccountMode.Create && (!generatedWords || !savedWords))
    )
      return
    dispatch({ kind: AttemptAction.Requesting })
    try {
      const url = await beginTargetAccess(selected.key, providerUrl, mode)
      dispatch({ kind: AttemptAction.Asked, url })
    } catch (cause) {
      dispatch({
        kind: AttemptAction.Failed,
        stage: DestinationStage.Failed,
        message: messageOf(cause, 'Could not request approval')
      })
    }
  }

  function waitForApproval() {
    if (approvalWait.current) return
    approvalWait.current = true
    const epoch = attemptEpoch.current
    dispatch({ kind: AttemptAction.Waiting })
    void waitForTargetApproval()
      .then(
        () => {
          if (epoch === attemptEpoch.current && mounted.current)
            dispatch({ kind: AttemptAction.Approved })
        },
        (cause: unknown) => {
          if (epoch !== attemptEpoch.current || !mounted.current) return
          dispatch({
            kind: AttemptAction.Failed,
            stage: DestinationStage.Failed,
            message:
              cause instanceof Error
                ? cause.message
                : 'Could not confirm approval'
          })
        }
      )
      .finally(() => {
        if (epoch === attemptEpoch.current) approvalWait.current = false
      })
  }

  function openApproval() {
    if (!approvalUrl) return
    const page = window.open('', '_blank')
    if (!page) {
      dispatch({
        kind: AttemptAction.Problem,
        message:
          'Your browser blocked the approval tab. Allow pop-ups and try again.'
      })
      return
    }
    try {
      page.opener = null
      page.location.replace(approvalUrl)
      page.focus()
    } catch {
      page.close()
      dispatch({
        kind: AttemptAction.Problem,
        message: 'Could not open the approval tab. Try again.'
      })
      return
    }
    dispatch({ kind: AttemptAction.Opened })
    waitForApproval()
  }

  async function connectApp() {
    const words =
      mode === AccountMode.Create ? generatedWords : enteredWords.trim()
    if (!words) return
    dispatch({ kind: AttemptAction.Requesting })
    try {
      await completeTargetAccess(words)
      dispatch({ kind: AttemptAction.Connected })
      setEnteredWords('')
    } catch (cause) {
      dispatch({
        kind: AttemptAction.Failed,
        stage: isAdmissionRejected(cause)
          ? DestinationStage.Finish
          : DestinationStage.Failed,
        message: messageOf(cause, 'Could not connect the app')
      })
    }
  }

  async function cancelConnection() {
    attemptEpoch.current++
    approvalWait.current = false
    dispatch({ kind: AttemptAction.Closing })
    try {
      // Choosing to close is choosing to end the copy the session holds. Every
      // other caller closes only what it owns and leaves the run alone.
      await cancelTargetAccess({ cancelRun: true })
      dispatch({ kind: AttemptAction.Reset })
      setEnteredWords('')
      setSavedWords(false)
    } catch (cause) {
      dispatch({
        kind: AttemptAction.Failed,
        stage: DestinationStage.Failed,
        message:
          cause instanceof Error
            ? cause.message
            : 'Could not close the connection safely'
      })
    }
  }

  /** Leaving a saved import is a real exit: nothing here is connected yet. */
  async function leaveSavedImport() {
    attemptEpoch.current++
    approvalWait.current = false
    dispatch({ kind: AttemptAction.Closing })
    try {
      await leaveResume()
      void navigate('/')
    } catch (cause) {
      dispatch({
        kind: AttemptAction.Failed,
        stage: DestinationStage.Failed,
        message:
          cause instanceof Error
            ? cause.message
            : 'Could not close the connection safely'
      })
    }
  }

  return {
    targets,
    providers,
    targetKey,
    providerUrl,
    selected,
    providerLabel,
    mode,
    stage,
    savedWords,
    generatedWords,
    copyStatus,
    enteredWords,
    approvalUrl,
    approvalTabOpened,
    approvalOpen,
    error,
    isResuming,
    destinationWriter,
    setTargetKey,
    setProviderUrl,
    setSavedWords,
    setEnteredWords,
    selectMode,
    copyRecoveryWords,
    requestApproval,
    openApproval,
    connectApp,
    cancelConnection,
    leaveSavedImport
  }
}

export type DestinationConnection = ReturnType<typeof useDestinationConnection>
