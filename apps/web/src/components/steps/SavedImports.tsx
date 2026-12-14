import { getLogger } from '@logtape/logtape'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { createTransferStorage } from '@sozos/persist'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Page } from '@/components/layout/Page'
import { useMigration } from '@/context'
import {
  compactFinishedImports,
  listSavedImports,
  removeSavedImport,
  type SavedImportRow
} from '@/lib/saved-imports'
/** What the screen asked for, so a report knows which press reached the store. */
const log = getLogger(['sozos', 'app', 'ui'])

import {
  removalCopy,
  rowButtons,
  savedImportHeading,
  savedImportNote,
  type Removal,
  type RowAction
} from '@/lib/saved-imports/copy'

/**
 * What this browser still owes somebody: the imports it has not finished, the
 * records it cannot read, and the previews waiting to be checked.
 *
 * The list is a projection of storage, read once when the screen opens, and the
 * only writes here are the three ways to remove a record. Every one of them
 * re-reads under the job lease in `lib/saved-imports`, so this list does not decide
 * whether a record may go.
 */
/** What a press hears while a copy is under way: it cannot start or remove one. */
const TRANSFER_RUNNING =
  'A transfer is running. Wait for it to finish, then try again.'

/** What a failed press says: the thrown sentence, or what the press was for. */
function actionError(cause: unknown, action: RowAction): string {
  if (cause instanceof Error) return cause.message
  return action === 'resume'
    ? 'Could not open this saved import'
    : 'Could not remove this local record'
}

/** One press: whether it is running, and what it answered. */
interface PressState {
  running: boolean
  answer: string
}

export function SavedImports() {
  const { beginResume, engine, isExecuting, refreshSavedImports } =
    useMigration()
  const navigate = useNavigate()
  const [rows, setRows] = useState<SavedImportRow[]>([])
  const [loading, setLoading] = useState(true)
  // Reading the list and answering a press are two different failures, so they
  // are two values: the read's own reason, and the press's one answer.
  const [readError, setReadError] = useState('')
  const [press, setPress] = useState<PressState>({ running: false, answer: '' })
  const busy = press.running
  const error = readError || press.answer
  // A record and the removal asked of it are one question, so they are one
  // value: two fields would be a pair that can be half set.
  const [removal, setRemoval] = useState<{
    row: SavedImportRow
    action: Removal
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setLoading(true)
      try {
        const storage = await createTransferStorage('browser')
        try {
          // A finished import with nothing left is compacted into its
          // confirmations: what stays here is work this
          // browser still has to do. A pass that cannot run (no Web Locks, a
          // storage error) leaves the record listed, with its own Forget action.
          await compactFinishedImports(storage).catch((failure: unknown) => {
            log.warning(
              'saved imports could not be compacted, so the list is what this browser still holds: {message}',
              {
                message:
                  failure instanceof Error ? failure.message : String(failure)
              }
            )
          })
          const saved = await listSavedImports(storage)
          if (!cancelled) setRows(saved)
        } finally {
          await storage.dispose()
        }
      } catch (cause) {
        log.warning('the saved imports could not be listed: {message}', {
          message: cause instanceof Error ? cause.message : String(cause)
        })
        if (!cancelled) {
          setReadError(
            cause instanceof Error
              ? cause.message
              : 'Could not read saved imports'
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // One press, one shape: a resume opens the record, a removal goes under the
  // lease that owns it, and every failure says which of the two it was.
  async function perform(action: RowAction, row: SavedImportRow) {
    if (busy) return
    // The confirm button is not disabled by either, so the press is answered
    // rather than dropped: a run holds the records this screen would touch.
    if (isExecuting || engine?.isActive()) {
      setPress({ running: false, answer: TRANSFER_RUNNING })
      return
    }
    setPress({ running: true, answer: '' })
    try {
      if (action === 'resume') {
        log.info('reopened saved import {id} from the saved list', {
          id: row.id
        })
        await beginResume(row.id)
        void navigate('/connect')
      } else {
        const storage = await createTransferStorage('browser')
        try {
          await removeSavedImport(storage, row.id, action)
        } finally {
          await storage.dispose()
        }
        setRows((current) => current.filter((entry) => entry.id !== row.id))
        setRemoval(null)
        refreshSavedImports()
      }
    } catch (cause) {
      setPress({ running: false, answer: actionError(cause, action) })
      return
    }
    setPress({ running: false, answer: '' })
  }

  const copy = removal ? removalCopy(removal.action, removal.row) : null

  return (
    <Page aria-labelledby="saved-imports-title">
      <p className="mb-4 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
        This browser only
      </p>
      <h1 id="saved-imports-title">Saved imports</h1>
      <p className="mb-4.5 text-base leading-copy text-muted-foreground">
        Imports this browser still needs to finish or check. File contents
        aren’t stored here.
      </p>
      <Alert variant="note" aria-label="Forgetting a record">
        <AlertDescription>
          <strong>Forgetting affects only this browser.</strong>
          <p>
            It removes your resume history and may remove change hints for
            future imports. Files in Sia and your cloud drive stay as they are.
          </p>
        </AlertDescription>
      </Alert>
      <p>
        <Link to="/">← Back to start</Link>
      </p>
      {loading && <p role="status">Checking saved imports…</p>}
      {error && !removal && (
        <Alert variant="note" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!loading && !readError && rows.length === 0 && (
        <p>No saved imports in this browser.</p>
      )}
      {!loading && rows.length > 0 && (
        <ul
          className="my-5 grid list-none gap-3 p-0"
          aria-label="Saved imports"
        >
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-x-4.5 gap-y-2.5 rounded-lg border border-line-strong bg-panel-soft p-4 [&_p]:my-0.75"
            >
              <div className="min-w-0 flex-1 basis-57.5">
                <h2 className="mb-1.75 text-title leading-normal text-ink-strong">
                  {savedImportHeading(row)}
                </h2>
                <p className="text-xs leading-body text-ink-faint">
                  Record {row.id} · {row.source ?? 'Unknown source'}
                  {row.fileCount !== null &&
                    ` · ${row.confirmed} of ${row.fileCount} files confirmed`}
                  {row.unreadable > 0 &&
                    ` · ${row.unreadable} couldn’t be read`}
                </p>
                {row.savedAt !== null && (
                  <p className="text-xs leading-body text-ink-faint">
                    Last saved {new Date(row.savedAt).toLocaleString()}
                  </p>
                )}
                {savedImportNote(row).map((line) => (
                  <p key={line} className="text-xs leading-body text-ink-faint">
                    {line}
                  </p>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {rowButtons(row).map((button) => (
                  <Button
                    key={button.action}
                    variant={button.action === 'resume' ? 'soft' : 'plain'}
                    size="app"
                    aria-label={button.ariaLabel}
                    disabled={busy || isExecuting}
                    onClick={() => {
                      setPress({ running: false, answer: '' })
                      if (button.action === 'resume')
                        void perform('resume', row)
                      else setRemoval({ row, action: button.action })
                    }}
                  >
                    {button.label}
                  </Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={removal !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setRemoval(null)
            setPress({ running: false, answer: '' })
          }
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{copy?.title}</DialogTitle>
            <DialogDescription
              render={<div className="grid gap-3 [&>p]:leading-body" />}
            >
              {copy?.body.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert">{error}</p>}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setRemoval(null)
                setPress({ running: false, answer: '' })
              }}
            >
              Keep record
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (removal) void perform(removal.action, removal.row)
              }}
            >
              {copy?.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}
