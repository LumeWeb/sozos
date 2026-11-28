# `@sozos/persist`

Where a transfer record lives, and how it is validated. Browser IndexedDB, node
filesystem or memory, all speaking one key API; one strict record format; one
confirmation ledger per account pair.

## The stored layout

| key                             | written                   | holds                                       |
| ------------------------------- | ------------------------- | ------------------------------------------- |
| `transfer:<jobId>`              | every save, last          | the header: version, job, status, `savedAt` |
| `transfer-plan:<jobId>`         | once, when the run starts | the reviewed plan, with no per-run marks    |
| `transfer-item:<jobId>:<index>` | when that item changes    | only what a run changed                     |

A save writes what changed, not the plan again. The header carries no counts:
progress and the resume watermark are recomputed from the item records, so a
crash between two writes cannot produce a checkpoint whose totals disagree with
its items. **Ordering is the safety property.** Plan and items land before the
header, and the header is the commit point, so a header can lag its items and
cannot lead them.

`readStoredCheckpoint` composes the records into one validated envelope and
returns a detached copy, or `null` when nothing is stored for that job.

## Refused records

A record this build did not write is refused, never converted: a different
version number, an unknown field, a header carrying a whole plan, a plan whose
`itemCount`/`totalSize` disagree with its items, a path that does not follow from
its own name and folder, two items reviewed to one path, a receipt on anything
but a committed replacement, progress counts the items do not support, a status
the items cannot support, or a watermark that is not the last committed item.

Refusing never edits the stored data. `parseTransferPlan` and
`parseTransferCheckpoint` are the gates; `writeStoredCheckpoint` validates what it
produces with the same rules.

Parsing establishes structural consistency, not authorization or native commit
proof. `@sozos/transfer` owns leased admission, fresh observations and
attempt/outcome writes. An object ID is an observation and a selector, never an
authorization or a deletion capability. A repository write acknowledgement does
not prove physical durability. Clearing browser storage filters this app's key
prefix, and foreign IndexedDB keys are left alone.

## A finished review

`isFinishedReview` answers one question about the `review-finished:<jobId>`
marker: was this review finished, and does the plan underneath still describe it?
Every item must be committed, or skipped as a reviewed collision with no attempt
of its own. A marker alone is not evidence, and a plan that was retried or
re-reviewed afterwards is not the review the marker describes.

## Confirmed copies

A finished import does not keep its journal. `recordConfirmedCopies` writes the
one thing a later file check needs into a single record at
`confirmed:<encodeURIComponent of the two bindings>`: per file, the reviewed path,
length, revision, modified time and whether it was a conversion. One key per account pair,
newest confirmation wins per file, newest 20,000 kept. `confirmedCopyHistory`
reads it back for the pair being compared and treats an unreadable record as no
history: the ledger can only sharpen a true statement ("this may have changed"
becomes "this did not change"), so losing it costs precision only.
