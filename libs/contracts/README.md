# `@sozos/contracts`

The types a source, a destination and the app share, plus the rules for reviewed
paths and admission. The device's upload budget lives in
`@lumeweb/sia-upload-pool`, because it is a memory question about Sia uploads
rather than vocabulary a source and a destination share.

## Modules

| module             | holds                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `endpoints.ts`     | `EndpointBinding` and the two checks that make an untrusted binding safe to persist                                  |
| `resource-path.ts` | reviewed paths, and the listing and ancestry guards that keep a path usable                                          |
| `resource.ts`      | a file or folder as a source reports it, and the metadata a destination stores                                       |
| `provider.ts`      | session tokens, one capability, `FileReader`                                                                         |
| `destination.ts`   | `FileWriter` and its optional replacement, overwrite and version capabilities, grouped writes, and the packed writer |
| `progress.ts`      | what a person watched happen                                                                                         |
| `plan.ts`          | the reviewed plan, one lifecycle value, and the saved checkpoint                                                     |
| `admission.ts`     | the names for a refusal that did not reach the destination                                                           |

## Rules the types encode

- **One lifecycle value.** A record carries `status: ExecutionStatus`. The screen
  the person sees is derived from the plan and their input.
- **A progress field records a measurement.** No field in `progress.ts` states that
  bytes arrived. `DestinationReceipt` records what the destination checked: the
  metadata identity and a hash of the bytes it consumed.
- **A conversion is measured before it is written.** A `converted` file's `size` is
  a planning bound until the source measures it, and the destination rejects a
  stream whose length differs from the reviewed size.
- **A saved record is parsed before use.** `validBinding` checks every binding read
  from storage.
- **Geometry is supplied by the destination.** `writeBudget` takes the slab size
  as an input, so Sia's 120 MiB slab is declared in `sia-storage` and nothing here
  fixes a destination's cost.

## What stays with the app

The preview lanes are a CPU count for local work — decoding and thumbnailing —
rather than a byte budget for uploads, so the app derives them beside the budget
it reads.
