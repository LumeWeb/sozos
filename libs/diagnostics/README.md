# @sozos/diagnostics

Where a log record goes, and what it is allowed to say. One `configureSync()` call
in the app, one set of sinks, and the same records from both threads.

## Two rules for categories

1. **A package names itself, once, in itself.** `libs/dropbox` logs under
   `['sozos', 'cloud', 'dropbox']`, written where that package keeps its other
   constants. There is no registry to edit: a new provider adds a literal in the
   new package and nothing else changes.
2. **Depth is derived where it happens.** A module inside a package takes a child
   (`logger.child('http')`), and a seam that drives several packages passes
   `logger.with({ jobId })` down. Nothing decides a level but the app.

No package configures logging. With no configuration, LogTape drops what it is
given, so a library or a worker logs freely and the app owns the switch.

## The spec

`category=level`, comma-separated, resolved from the URL, then storage, then the
build:

```
?log=sozos.cloud=debug          every provider and the HTTP seam under each
?log=sozos.sia=trace,sozos.app=off
?log=debug                      the app root, which is the shortest useful thing
?log=off                        silence everything
```

`warn`, `err` and `crit` are accepted for the people who type them. An entry that
names an unknown level is dropped and reported, never thrown: a typo should not
take away the part that was right.

## Flows

- Main thread: `configureDiagnostics({ spec })` — a record window (500), a console
  sink that prints each record the spec enabled as it arrives, and any sink of the
  caller's own.
- Worker: `installWorkerForwarder()` from `@sozos/diagnostics/worker`. The app
  posts its spec at spawn, the worker filters with it, and every record crosses as
  `{ sozosLog: … }` — the same trick the shard reports use.
- A download: `downloadDiagnostics()`, JSON Lines, one header line naming the build
  and then one line per record.

Values are scrubbed at the edge, where a record leaves the process: signed query
fields, bearer tokens, anything named like a phrase or a key, addresses and card,
Social Security and resident-registration numbers, JSON Web Tokens, errors reduced
to their name and message, and long strings cut. A report is a file a person may
hand to somebody else.

The last five are `@logtape/redaction`'s patterns rather than ours: they are the
shapes a name a person typed can arrive in, and its card pattern only replaces a
digit run that passes the Luhn check, so an order number stays readable. Its
field-name decorator is not used — it walks a record without breaking a cycle and
prints a byte key as an object of numbers, which are the two leaks this file exists
to stop.

The text rules live in one list, `TEXT_RULES` in `src/redact.ts`, applied in the
order they appear; a test gives each rule a sample and fails a rule that arrives
without one. A rule is scrubbed at most once: `cleanText(cleanText(x))` is
`cleanText(x)`, because a record is scrubbed when a worker forwards it and again
when a report is written.

The window keeps what was logged and scrubs what it is asked for, rather than
scrubbing as a record arrives — a key typed a minute from now has to be able to
clean a record from a minute ago, and `suspect(value)` is how it learns. A string
is scrubbed as itself; `ArrayBuffer` and views are scrubbed as hex, base64 and raw
characters, because an app key is bytes on the wire and a formatter may print any
of those.

The console and the caller's own sink are scrubbed on the way in: the console
prints a record as it arrives and the caller's sink keeps it, so anything learned
afterwards is out of reach of both.

## Remembering a spec

`resolveSpec` takes the values it decides from, so it can be tested without a
browser. `storedSpec()` and `rememberSpec(spec)` are the two functions that reach
for the browser's own `localStorage`; an app calls those, not `localStorage`, and
never sees the key:

```ts
const { spec, remember } = resolveSpec({
  search: location.search,
  stored: storedSpec(),
  fallback: import.meta.env.DEV ? 'debug' : 'warning'
})
if (remember) rememberSpec(spec)
configureDiagnostics({ spec })
```

`localStorage` rather than the IndexedDB store the transfer records live in: the
spec has to be applied before anything is mounted, and the drivers above
`localStorage` all answer with a promise. A browser that refuses storage gets a
logger anyway — it just does not get a remembered one.
