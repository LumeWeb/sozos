import { Button } from '@/components/ui/button'
import { AccountMode } from '@/target-registry'
import { Input } from '@/components/ui/input'
import type { DestinationConnection } from './use-destination-connection'

const panel = 'mt-5 rounded-xl border border-border bg-card p-pad shadow-panel'
const eyebrow =
  'text-state font-extrabold tracking-label text-ink-faint uppercase'
const title = 'mt-1.5 mb-2.25 font-sans text-title font-bold tracking-title'
const hint = 'text-xs leading-body text-ink-faint'
const label = 'mt-4.5 mb-2 block text-body font-semibold'
const actions = 'mt-6 flex flex-wrap gap-2.75'

/**
 * The last step of connecting: the words that prove this is the account that was
 * just approved.
 *
 * A created account already has them in hand, so it says so; an existing one
 * types them. The words are the identity, so the two cover every case.
 */
export function FinishStep({
  connection
}: {
  connection: DestinationConnection
}) {
  const {
    mode,
    selected,
    generatedWords,
    enteredWords,
    setEnteredWords,
    connectApp,
    cancelConnection
  } = connection
  return (
    <div className={panel}>
      <p className={eyebrow}>Account setup · Recovery</p>
      <h3 className={title}>Finish connecting {selected?.app.name}</h3>
      {mode === AccountMode.Existing ? (
        <>
          <label htmlFor="recovery-input" className={label}>
            Recovery words
          </label>
          <Input
            id="recovery-input"
            value={enteredWords}
            onChange={(event) => setEnteredWords(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </>
      ) : (
        <p className={hint}>Your saved recovery words will connect this app.</p>
      )}
      <div className={actions}>
        <Button
          size="app"
          disabled={
            mode === AccountMode.Create ? !generatedWords : !enteredWords.trim()
          }
          onClick={() => void connectApp()}
        >
          Connect app
        </Button>
        <Button
          variant="plain"
          size="app"
          onClick={() => void cancelConnection()}
        >
          Cancel connection
        </Button>
      </div>
    </div>
  )
}
