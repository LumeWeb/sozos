# Sozos

Sozos copies files from a cloud drive into Sia Storage, and it does the work from a
browser page that talks to both services directly. The page reads the drive with the
person's own token and writes through the account's own Sia Storage session, so the
project ships as a static build of HTML, JavaScript, and a policy file for the host,
with no server of its own that could hold a credential or queue a copy.

The copy is reviewed before it runs. Every file receives a decision, and the account's
own figures appear beside the size of the selected work, which means a start the account
cannot hold is refused instead of half-run. During the copy, progress arrives as a count
of files and a rate, and the checkpoint kept in the browser lets an interrupted run
continue from where it stopped.

## How a copy runs

The screens follow one order, and each screen is a route in `apps/web`.

The first screen at `/connect` picks where files come from and where they go. A source
is any drive that implements the `CloudProvider` contract, which today covers Google
Drive, Dropbox, OneDrive, Koofr, and Nextcloud. A destination is a Sia Storage indexer,
which may be Pinner, Sia Storage, or any https origin typed into the custom field.

The picker at `/select-files` lists the drive, walks folders, and searches them. The
drive decides what is importable, so a document it can convert arrives as a file that
says so, an empty file does not arrive at all, and an entry whose name cannot be used in
a copied path is reported and stepped over while the rest of the folder continues to
list.

The review at `/review` turns the selection into rows with decisions, states the
account's limit, pinned bytes, and free space, orders replacements ahead of additions,
and refuses a start that the account cannot hold.

The copy at `/transfer` runs under one lease across the device, groups writes into
slabs, keeps a bounded number of them in flight, and reports an outcome for every file.

Saved imports at `/saved-imports` lists the runs this browser remembers, so an import
can be resumed after the tab closes or the network drops.

## Layout

```
apps/web            the application: connect, picker, review, transfer, saved imports
apps/consumer       a harness that drives the packages on one screen
libs/contracts      the types every package agrees on, and the path rules
libs/cloud          provider plumbing: authenticated client, OAuth, listing traces
libs/google-drive   one package per source drive, registered by name
libs/dropbox
libs/onedrive
libs/koofr
libs/nextcloud
libs/sia-storage    the destination: account figures, writes, inventory, metadata
libs/sia-worker     the worker that owns native SDK state and stream admission
libs/transfer       the copy: coordinator, lease, grouping, ordering, checkpoints
libs/persist        what the browser keeps between visits
libs/diagnostics    where a record goes, and what it may say
tools/css-guard     stylesheet invariants, run as part of lint
tools/oxlint-sozos  the two lint rules with no ready-made equivalent
```

Each package names itself where it lives, and no central list decides which packages
exist. Third-party versions live in one catalog in `pnpm-workspace.yaml`, where a
package asks for `catalog:` so versions cannot drift from one package to the next.

## Run it locally

Node 22 and pnpm 11.29.0 are the versions the checks run on, as `.github/workflows/ci.yml`
shows, and newer releases are expected to work as well.

```sh
git clone https://github.com/LumeWeb/sozos.git
cd sozos
pnpm install --frozen-lockfile
pnpm --filter @sozos/web dev
```

The dev server binds `http://127.0.0.1:5199` and fails rather than moving to another
port, so an OAuth origin registered once keeps matching. A file placed in
`apps/web/.env.local` is read by the dev server and by the build.

Two of the three sign-ins need an application id before they work. Without one, that
drive refuses in place and names the variable it is missing, while the other drives
continue to work. Nothing else in the app depends on those ids.

### Get an application id

For Google Drive, create an OAuth client of type Web application in the Google Cloud
Console, add `http://127.0.0.1:5199` as an authorized JavaScript origin, and request the
scope `https://www.googleapis.com/auth/drive.readonly`. Google matches the origin
exactly, so every host that serves the app needs its own entry.

For Dropbox, create a scoped app, add `http://127.0.0.1:5199/` with the trailing slash
and no path as a redirect URI, and enable `files.metadata.read`,
`files.content.read`, and `account_info.read`. A token issued before a scope was added
needs a fresh consent.

For Microsoft, register a single-page application and add both
`http://127.0.0.1:5199/` and `http://127.0.0.1:5199/redirect.html` as redirect URIs.
The first is the page a redirect sign-in returns to, and the second is MSAL's silent
renewal frame, which loads in an iframe of this origin and therefore cannot be the app
root, whose policy forbids framing.

Koofr and Nextcloud ask for an account and a server address inside the app, so they need
no variable. The destination reads `VITE_SIA_INDEXER_URL`, which falls back to
`https://sia.pinner.xyz` when it is unset, as `DEFAULT_INDEXER_URL` in
`libs/contracts/src/endpoints.ts` defines. `apps/web/.env.example` lists all four
variables with the registration notes for each one, and a value set there applies to the
build that reads it rather than to the files served afterwards.

Client secrets do not belong in these files, because everything in `.env.example` is
inlined into served JavaScript and is public by construction.

## Checks

```sh
pnpm lint                       # oxlint, the stylesheet guard, then each package
pnpm check-types                # add --force when a cached result would hide an error
pnpm test                       # every package's suite
pnpm fmt:check                  # prettier
pnpm build                      # turbo run build, per package
pnpm build:storybook            # the component stories
```

A single package can be checked on its own while working on it:

```sh
pnpm --filter @sozos/contracts test
pnpm --filter @sozos/web check-types
```

The application's suite renders in Chromium, so the browser is installed once per
machine:

```sh
pnpm --filter @sozos/web exec playwright install --with-deps chromium
```

Library suites run in Node, and provider suites answer with real `Response` objects so
that a bug in the HTTP client cannot hide behind a fake. Fixtures are synthetic, which
means a name, an id, and a size that describe the shape under test and nothing about a
real drive.

CI runs `fmt:check`, `lint`, `check-types`, `test`, and `build` on every pull request and
on every push to `develop`.

## Serving a build

`pnpm build` writes `apps/web/dist`, where two files matter to a host. The `_headers`
file carries the cross-origin and content policy, and `redirect.html` is MSAL's renewal
bridge. `apps/web/scripts/check-build.mjs` reads the artifact back after a build and
fails when the document, the bridge, and `_headers` disagree.

A host that ignores `_headers` still works, because the same policy is inlined into the
document, and a gateway that serves content by address reads no such file at all, so the
inlined policy is the one that applies there. A host that serves the app from an origin
other than the one registered with a provider does not work, because the sign-in origin
must match exactly.

## Logging

Records are LogTape records addressed by category, and the categories in use are
`sozos.app`, `sozos.app.ui`, `sozos.app.run`, `sozos.cloud.<provider>`,
`sozos.cloud.<provider>.http`, `sozos.cloud.auth`, `sozos.sia.*`, `sozos.transfer`, and
`sozos.persist`. A level is set per category from the URL through
`?log=sozos.cloud=debug`, from `localStorage['sozos:log']`, or from a fallback of `debug`
in development and `warning` in a build.

Each listing entry is traced at `debug` as the drive sent it beside what the mapping
read, so a name or a length that reaches the screen wrong names its own field. That
trace writes one line per file, which is why it sits below the default level.

## Licence

See `LICENSE`.
