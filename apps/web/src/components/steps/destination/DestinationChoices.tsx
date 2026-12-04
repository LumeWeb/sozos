import { AccountMode } from '@/target-registry'
import { useState } from 'react'
import { messageOf } from '@sozos/contracts'
import { Button } from '@/components/ui/button'
import { FOCUS_RING_CLASS } from '@/components/ui/focus-ring'
import { Input } from '@/components/ui/input'
import {
  indexerName,
  parseIndexerAddress,
  ProviderRequirement
} from '@/provider-policy'
import type { DestinationConnection } from './use-destination-connection'
import { DestinationStage } from './destination-state'

/**
 * A row is a box: it sets its own height from its padding and the 42px avatar it
 * holds, so it overrides the button's default height. `h-auto` is the whole rule.
 */
const choice =
  'flex h-auto w-full flex-wrap items-center justify-start gap-4 rounded-lg border border-line-strong bg-card p-4 text-left font-normal text-foreground hover:border-accent-line aria-pressed:border-accent aria-pressed:bg-panel-soft aria-pressed:shadow-selected'

const avatar =
  'flex-none grid size-10.5 place-items-center rounded-lg bg-panel-sunken font-heading text-display text-accent-ink'

const name = 'mb-0.75 block truncate text-sm leading-normal'
const detail = 'block text-xs leading-compact text-ink-faint'
// Ink: `accent` is shadcn's hover background, so a check drawn with it disappears
// into the card.
const tick = 'ml-auto text-title-lg leading-normal text-accent-ink'
const sectionTitle =
  'mt-1.5 mb-2.25 font-sans text-title font-bold tracking-title'
const hint = 'text-xs leading-body text-ink-faint'
const actions = 'mt-6 flex flex-wrap gap-2.75'
const signup = `justify-self-end text-caption text-accent-ink underline underline-offset-2 ${FOCUS_RING_CLASS}`
const addressForm = 'grid gap-1.25'
/** The scheme the address is given, shown once so it is not typed twice. */
const addressRow = 'flex items-center gap-2'
const addressPrefix =
  'flex-none select-none text-sm leading-normal text-ink-faint'

/** Which row the storage account was chosen from. */
enum ChosenRow {
  /** One of the indexers this build lists; the applied address names it. */
  Named = 'named',
  /** An address typed into the field under that row. */
  Custom = 'custom'
}

/** The chosen row, and the field a custom row carries. */
type ProviderChoice =
  | { kind: ChosenRow.Named }
  | { kind: ChosenRow.Custom; typed: string; problem: string }

const NO_CUSTOM_ADDRESS: ProviderChoice = {
  kind: ChosenRow.Custom,
  typed: '',
  problem: ''
}

/**
 * The two choices a new Sia app connection needs, in the order they are made:
 * which app to write into, then which storage account pays for it.
 *
 * They are rows, because each row holds a sentence the person needs in order to
 * choose (what the app is, whether the account is free), and a menu cannot show
 * two lines per option. The identity decision (existing
 * account or new access) follows, because it only makes sense once both are set.
 */
export function DestinationChoices({
  connection
}: {
  connection: DestinationConnection
}) {
  const {
    targets,
    providers,
    targetKey,
    providerUrl,
    providerLabel,
    selected,
    stage,
    isResuming,
    setTargetKey,
    setProviderUrl,
    selectMode,
    leaveSavedImport
  } = connection
  const choosing = stage === DestinationStage.Select
  // A resumed import connects with the deployment its plan recorded, so the
  // provider rows have no choice to offer.
  const picking = choosing && !isResuming
  // One value says which row is chosen, so choosing a row ends the choice of the
  // other: a custom address and a listed indexer cannot both be in force.
  const [chosen, setChosen] = useState<ProviderChoice>({
    kind: ChosenRow.Named
  })
  const custom = chosen.kind === ChosenRow.Custom
  // A custom indexer has an endpoint only while the field names one, so the
  // account actions wait for an address rather than for a key press.
  const applied = custom && providerUrl !== ''

  /**
   * The field after a keystroke. An address that names an indexer becomes the
   * endpoint at once; one that cannot is carried with the sentence it earned, and
   * the row is left with nothing to approve against.
   */
  function typeAddress(typed: string) {
    if (!typed.trim()) {
      setProviderUrl('')
      setChosen({ kind: ChosenRow.Custom, typed, problem: '' })
      return
    }
    try {
      setProviderUrl(parseIndexerAddress(typed))
      setChosen({ kind: ChosenRow.Custom, typed, problem: '' })
    } catch (cause) {
      setProviderUrl('')
      setChosen({ kind: ChosenRow.Custom, typed, problem: messageOf(cause) })
    }
  }

  return (
    <>
      <div
        className="grid gap-2"
        role="group"
        aria-label="Registered destination apps"
      >
        {targets.map((target) => (
          <Button
            key={target.key}
            type="button"
            variant="outline"
            className={choice}
            aria-pressed={target.key === targetKey}
            disabled={!choosing}
            onClick={() => setTargetKey(target.key)}
          >
            <span className={avatar} aria-hidden="true">
              S
            </span>
            <span>
              <b className={name}>{target.app.name}</b>
              <small className={detail}>{target.app.description}</small>
            </span>
            <span className={tick} aria-hidden="true">
              {target.key === targetKey ? '✓' : ''}
            </span>
          </Button>
        ))}
      </div>
      {!targets.length && (
        <p role="alert">
          No verified destination app is registered in this build.
        </p>
      )}
      <h3 className={sectionTitle}>Choose a storage provider</h3>
      <p className={hint}>
        Your Sia app needs a separate storage account. You may need to sign in
        or choose a plan with the provider.
      </p>
      {isResuming && (
        <p className={hint} data-slot="resume-provider">
          This import goes to {providerLabel}, the provider it was saved with.
        </p>
      )}
      <div className="grid gap-2" role="group" aria-label="Storage providers">
        {providers.map((candidate) => (
          <div key={candidate.url} className="grid gap-1.25">
            <Button
              type="button"
              variant="outline"
              className={choice}
              aria-pressed={
                chosen.kind === ChosenRow.Named && providerUrl === candidate.url
              }
              disabled={!picking}
              onClick={() => {
                setProviderUrl(candidate.url)
                setChosen({ kind: ChosenRow.Named })
              }}
            >
              <span className={avatar} aria-hidden="true">
                {candidate.name.slice(0, 1)}
              </span>
              <span>
                <b className={name}>{candidate.name}</b>
                <small className={detail}>
                  {candidate.requirement === ProviderRequirement.FreeAccount
                    ? 'Free account available'
                    : 'Paid account required'}
                </small>
              </span>
              <span className={tick} aria-hidden="true">
                {chosen.kind === ChosenRow.Named &&
                providerUrl === candidate.url
                  ? '✓'
                  : ''}
              </span>
            </Button>
            <a
              className={signup}
              href={candidate.signupUrl}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              Set up {candidate.name} account ↗
            </a>
          </div>
        ))}
        <div className={addressForm}>
          <Button
            type="button"
            variant="outline"
            className={choice}
            aria-pressed={custom}
            disabled={!picking}
            onClick={() => {
              // The row is already the answer when it is pressed again: clearing
              // the endpoint here would leave the address in the field with
              // nothing to approve against.
              if (custom) return
              setProviderUrl('')
              setChosen(NO_CUSTOM_ADDRESS)
            }}
          >
            <span className={avatar} aria-hidden="true">
              C
            </span>
            <span>
              <b className={name}>Custom indexer</b>
              <small className={detail}>
                {applied
                  ? indexerName(providerUrl)
                  : 'Use your own Sia indexer'}
              </small>
            </span>
            <span className={tick} aria-hidden="true">
              {applied ? '✓' : ''}
            </span>
          </Button>
          {custom && (
            <div className={addressForm}>
              <div className={addressRow}>
                <span className={addressPrefix}>https://</span>
                <Input
                  aria-label="Indexer address"
                  className="min-w-0 flex-1"
                  placeholder="indexer.example"
                  autoComplete="off"
                  spellCheck={false}
                  value={custom ? chosen.typed : ''}
                  disabled={!picking}
                  onChange={(event) => typeAddress(event.target.value)}
                />
              </div>
              {chosen.problem && (
                <p role="alert" className={hint}>
                  {chosen.problem}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      {choosing && selected && (
        <div className={actions}>
          {selected.modes.includes(AccountMode.Existing) && (
            <Button
              size="app"
              disabled={custom && !applied}
              onClick={() => void selectMode(AccountMode.Existing)}
            >
              Use an existing account
            </Button>
          )}
          {!isResuming && selected.modes.includes(AccountMode.Create) && (
            <Button
              variant="soft"
              size="app"
              disabled={custom && !applied}
              onClick={() => void selectMode(AccountMode.Create)}
            >
              Create new access
            </Button>
          )}
          {isResuming && (
            <Button
              variant="plain"
              size="app"
              onClick={() => void leaveSavedImport()}
            >
              Back to start
            </Button>
          )}
        </div>
      )}
    </>
  )
}
