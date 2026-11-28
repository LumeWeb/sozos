# `@sozos/contracts`

The types a source, a destination and the app share, plus the arithmetic for
reviewed paths, admission and capacity.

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
| `capacity.ts`      | device signals to a buffer budget, then rails, buffer depth and preview lanes                                        |
| `admission.ts`     | the name for a refusal that did not reach the destination                                                            |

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
- **Geometry is supplied by the destination.** `laneBudget` takes slab size, slab
  cap, rail cap, floor and ceiling as inputs. Sia's 120 MiB slab is declared in
  `sia-storage`.

## Numbers `capacity.ts` returns

The caller uses both `rails` and `uploadSlabs`, and they are chosen in that order
so the reserve `rails × (uploadSlabs + 2) × slabBytes` fits the device budget
wherever one commit fits at all. On a device where one commit cannot fit,
`overBudget` is true: no division of memory makes one upload smaller.
