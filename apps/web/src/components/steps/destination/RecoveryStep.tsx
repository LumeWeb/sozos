import { Check, Copy } from 'lucide-react'
import { AccountMode } from '@/target-registry'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { DestinationConnection } from './use-destination-connection'
import { WordCopy } from './destination-state'

const panel = 'mt-5 rounded-xl border border-border bg-card p-pad shadow-panel'
const eyebrow =
  'text-state font-extrabold tracking-label text-ink-faint uppercase'
const title = 'mt-1.5 mb-2.25 font-sans text-title font-bold tracking-title'
const hint = 'text-xs leading-body text-ink-faint'
const actions = 'mt-6 flex flex-wrap gap-2.75'
const words =
  'relative rounded-control bg-muted px-5 py-5 pr-16.5 font-mono text-sm leading-room break-words [&_p]:m-0'
const copyControl = 'absolute top-3 right-3'
const saveLabel =
  'flex cursor-pointer items-center gap-2.75 text-body font-semibold'

/**
 * The recovery words, which are the account's identity: either a new set to write
 * down, or a reminder that the saved set is what connects an already-approved
 * account.
 *
 * Copying is offered and does not count as saving: the checkbox is a separate
 * act, and the approval stays disabled until it is ticked. That is the
 * one place in the flow where a convenience could cost someone their account.
 */
/** The parts of the connection this panel answers for. */
type RecoveryConnection = Pick<
  DestinationConnection,
  | 'mode'
  | 'generatedWords'
  | 'copyStatus'
  | 'savedWords'
  | 'setSavedWords'
  | 'copyRecoveryWords'
  | 'requestApproval'
  | 'cancelConnection'
>

export function RecoveryStep({
  connection
}: {
  connection: RecoveryConnection
}) {
  const {
    mode,
    generatedWords,
    copyStatus,
    savedWords,
    setSavedWords,
    copyRecoveryWords,
    requestApproval,
    cancelConnection
  } = connection
  return (
    <div className={panel}>
      <p className={eyebrow}>Account setup · Recovery</p>
      {mode === AccountMode.Create ? (
        <>
          <h3 className={title}>Keep your recovery words safe</h3>
          <p className={hint}>
            Save these words in order somewhere safe. You’ll need them to
            reconnect later. Sozos can’t recover them if you lose them.
          </p>
          {generatedWords && (
            <>
              <div data-slot="recovery-words" className={words}>
                <p>{generatedWords}</p>
                <Button
                  variant="plain"
                  size="icon"
                  className={copyControl}
                  aria-label="Copy recovery words"
                  title="Copy recovery words"
                  onClick={() => void copyRecoveryWords()}
                >
                  {copyStatus === WordCopy.Copied ? (
                    <Check size={18} aria-hidden="true" />
                  ) : (
                    <Copy size={18} aria-hidden="true" />
                  )}
                </Button>
              </div>
              {copyStatus === WordCopy.Copied && (
                <p role="status" className={hint}>
                  Copied. Save the words somewhere safe before continuing.
                </p>
              )}
              {copyStatus === WordCopy.Failed && (
                <p role="alert" className={hint}>
                  Couldn’t copy. Select and copy the words manually.
                </p>
              )}
            </>
          )}
          <label className={saveLabel}>
            {/* Ticking before the words exist would acknowledge a set nobody has
                seen, and the approval would open the moment they arrive. */}
            <Checkbox
              checked={savedWords}
              onCheckedChange={setSavedWords}
              disabled={!generatedWords}
            />{' '}
            I saved these recovery words
          </label>
        </>
      ) : (
        <>
          <h3 className={title}>Use your saved recovery words</h3>
          <p className={hint}>
            Approve this app with your storage provider first. Then return here
            to enter the recovery words for the account you approved.
          </p>
        </>
      )}
      <div className={actions}>
        <Button
          size="app"
          disabled={
            mode === AccountMode.Create && (!generatedWords || !savedWords)
          }
          onClick={() => void requestApproval()}
        >
          Request approval
        </Button>
        <Button
          variant="plain"
          size="app"
          onClick={() => void cancelConnection()}
        >
          Back to choices
        </Button>
      </div>
    </div>
  )
}
