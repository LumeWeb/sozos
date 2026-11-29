# `@sozos/sia-storage`

The Sia Storage destination: a `FileWriter` over the Sia Storage app's metadata
schema, plus the geometry and the inventory scanner that belong to that app.

## The numbers come from the geometry

A slab is 4 MiB per shard over 30 shards: 40 MiB of payload, 120 MiB of buffers
while it fills. The SDK allocates all shard buffers zeroed when an upload starts,
so a 19 KB file still holds a whole slab, and a trailing partial slab is padded
to the full size. `uploadPeakBytes(slabs) = (slabs + 2) × 120 MiB`, where the two
extra slabs are the ones being encoded and pinned while the next fills. This is
the module `@sozos/contracts` takes its lane geometry from.

## One packed upload is one commit

`writePacked` hashes and counts one forward stream, requires EOF, requires the
exact reviewed size and an `add()` count that matches what was consumed, then
completes app metadata and pins. **The receipt's hash comes from the bytes this
app sent**: a provider's own observation is a different value.

`writeGroup` is one commit for several plain copies: a slab's payload capacity is
charged whatever the object holds, so grouping a migration is what makes it fit
in a plan. Serial: one upload, sources pulled in the order reviewed, each opened
lazily, so a source the packer never reaches is never opened.

A commit that fails after it began is thrown rather than turned into per-item
results: no file can be pointed to, and N independent failures would hide the
block. Per-item failures are the ones the SDK declares (a source that fails
mid-`add` registers no object), plus metadata and pin failures after finalize.

## Refusals that never reached the destination

`SiaAdmissionRejected` is wire evidence the call never began, so it is the only
error that carries `effect: 'not-committed'`. Everything else that fails during a
write stays uncertain, because native finalize declares no partial-object
contract. A refusal costs a re-read, and no retry is attempted.

## One write at a time

The SDK admits one operation at a time and refuses a second. So `describe`,
`inspectExisting`, `writeFile`, `writeThumbnail` and the removal step of a
replacement queue behind a rail, so they take turns. Rails are sized by
the device: each in-flight commit holds about two slabs, so a device that can
afford one is told one. A caller that starts more work waits for a permit; nothing
is refused or dropped, and a freed rail goes to whoever asked first.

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
