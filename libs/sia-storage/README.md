# `@sozos/sia-storage`

The Sia Storage destination: a `FileWriter` over the Sia Storage app's metadata
schema, plus the inventory scanner that belongs to that app.

## The numbers come from the slab

A slab is 4 MiB per shard over 30 shards: 40 MiB of payload, 120 MiB of buffers
while it fills. The SDK allocates all shard buffers zeroed when an upload starts,
so a 19 KB file still holds a whole slab, and a trailing partial slab is padded
to the full size. `commitPeakBytes(slabs) = (slabs + 1) × 120 MiB`, where the
extra slab is the one being encoded and pinned while the next fills. The
constants, and the budget derived from them, come from
`@lumeweb/sia-upload-pool`; this package states Sia's slab as its geometry.

## One packed upload is one commit

`writePacked` hashes one forward stream, requires EOF, requires the exact
reviewed size and an `add()` count that matches what was consumed, then completes
app metadata and pins. The review size is held by the pool's counted source, so
a byte past it is never hashed or forwarded. **The receipt's hash comes from the
bytes this app sent**: a provider's own observation is a different value.

`writeGroup` is one commit for several plain copies: a slab's payload capacity is
charged whatever the object holds, so grouping a migration is what makes it fit
in a plan. Serial: one upload, sources pulled in the order reviewed, each opened
lazily, so a source the packer never reaches is never opened.

A commit that fails after it began is thrown rather than turned into per-item
results: no file can be pointed to, and N independent failures would hide the
block. Per-item failures are the ones the SDK declares (a source that fails
mid-`add` registers no object), plus metadata and pin failures after finalize.

## Refusals that never reached the destination

`SiaAdmissionRejected` is wire evidence the call never began, and
`SiaRailLimitUnreadable` is this process refusing before it read a limit it could
use; both carry `effect: 'not-committed'` and cost a re-read. Everything else that
fails during a write stays uncertain, because native finalize declares no
partial-object contract, and no retry is attempted.

## Commits under a permit

The SDK keeps each packed upload's slab buffer and shard limiter to itself, so two
commits are two independent uploads. The commit count comes from the device: each
in-flight commit holds about two slabs, so `writeBudget` decides how many fit. A
caller that starts more work than the device can hold waits on
`createWritePool`; nothing is refused or dropped, and a freed permit goes to
whoever asked first. A limit the device could not report is refused before any
work starts, and that refusal is named so a caller reports it as not committed.

## A replacement records before it deletes

`overwrite.uploadThenRemoveCurrent` stages the replacement without writing
(verify the reviewed object is still current, stamp the new copy later than every
version), uploads, asks the caller to record the confirmed upload, and only then
removes the reviewed object. If recording fails, deletion never begins. If a
different object became current, it stops. An extra version stays readable.

## Native lifetime is explicit

`createPackedWriter` owns every upload and object handle it creates and frees them
in `dispose()`, after borrows drain, throwing an `AggregateError` if cleanup fails.
Local frees and worker retirement never delete remote objects and never prove
physical cleanup.

## What this does not prove

The contract tests run offline against synthetic SDK ports, with separate
Fetch-forbidden checks of the WASM primitives. Deployed payload/slab acceptance and
interoperability with the Sia Storage application are unproved, and the vendored
consumer fixture (`src/__tests__/__fixtures__/sia-storage/`, MIT, upstream commit in its
PROVENANCE) proves source-contract compatibility only.
